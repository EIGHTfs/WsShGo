// Package systemstats 采集网关本机的基础性能指标，供前端空状态与会话页的状态面板显示。
// 零第三方依赖：直接读 Linux /proc 与 statfs，群晖 DSM 可用。
package systemstats

import (
	"bufio"
	"os"
	"strconv"
	"strings"
	"sync"
	"syscall"
)

// 具名常量：采集间隔与单位换算集中定义，避免散落的魔数。
const (
	procStatPath     = "/proc/stat"
	procMemInfoPath  = "/proc/meminfo"
	procLoadAvgPath  = "/proc/loadavg"
	bytesPerKilobyte = 1024
	percentScale     = 100
	cpuSampleWindow  = "cpu"
)

// Disk 是一块挂载盘的容量信息。
// 多盘 NAS（群晖每块盘一个 /volumeN）需要逐块展示，所以用数组而非单值。
type Disk struct {
	Device     string  `json:"device"`
	MountPoint string  `json:"mount_point"`
	Total      uint64  `json:"total_bytes"`
	Used       uint64  `json:"used_bytes"`
	Percent    float64 `json:"percent"`
}

// Snapshot 是一次采集的结果快照。
// 百分比字段为 0–100 的整数，容量字段单位为字节。
// Disk* 单盘字段保留给只关心"主盘"的场景；多盘明细在 Disks 数组里。
type Snapshot struct {
	CPUPercent    float64   `json:"cpu_percent"`
	CPUCores      int       `json:"cpu_cores"`
	MemoryPercent float64   `json:"memory_percent"`
	MemoryUsed    uint64    `json:"memory_used_bytes"`
	MemoryTotal   uint64    `json:"memory_total_bytes"`
	DiskPercent   float64   `json:"disk_percent"`
	DiskUsed      uint64    `json:"disk_used_bytes"`
	DiskTotal     uint64    `json:"disk_total_bytes"`
	DiskPath      string    `json:"disk_path"`
	Disks         []Disk    `json:"disks"`
	LoadAverage   []float64 `json:"load_average"`
	// 网络累计字节差（目标机采集时填充；网关本机采集留 0，前端按 0 不显示）。
	NetworkUpload   uint64 `json:"network_upload_bytes"`
	NetworkDownload uint64 `json:"network_download_bytes"`
}

// previousCPUSample 保存上一次的 CPU 累计时间，用于算出两次采样间的占用率。
// CPU 占用率是差分值，单次读 /proc/stat 的累计值本身没有意义。
// mutex 保护：多个请求可能同时采集，差分基准不能被并发写坏。
var (
	previousCPUSample *cpuTimes
	cpuSampleMutex    sync.Mutex
)

type cpuTimes struct {
	idle  uint64
	total uint64
}

// Collect 采集一次系统状态快照。
// diskPath 由调用方传入（数据目录所在盘），避免在这里写死挂载点。
func Collect(diskPath string) (Snapshot, error) {
	snapshot := Snapshot{DiskPath: diskPath, LoadAverage: []float64{}}
	cpuPercent, cores, err := readCPUUsage()
	if err == nil {
		snapshot.CPUPercent = cpuPercent
		snapshot.CPUCores = cores
	}
	memoryPercent, used, total, err := readMemoryUsage()
	if err == nil {
		snapshot.MemoryPercent = memoryPercent
		snapshot.MemoryUsed = used
		snapshot.MemoryTotal = total
	}
	diskPercent, diskUsed, diskTotal, err := readDiskUsage(diskPath)
	if err == nil {
		snapshot.DiskPercent = diskPercent
		snapshot.DiskUsed = diskUsed
		snapshot.DiskTotal = diskTotal
		// 本机只查这一个挂载点，同样填进 Disks，前端无需区分单盘/多盘两条渲染路径。
		snapshot.Disks = []Disk{{
			Device: diskPath, MountPoint: diskPath, Total: diskTotal, Used: diskUsed,
			Percent: diskPercent,
		}}
	}
	snapshot.LoadAverage = readLoadAverage()
	return snapshot, nil
}

// readCPUUsage 通过两次 /proc/stat 采样的差值算 CPU 使用率。
// 首次调用没有基准，返回 0；后续调用基于上一次的累计值算区间占用。
func readCPUUsage() (float64, int, error) {
	file, err := os.Open(procStatPath)
	if err != nil {
		return 0, 0, err
	}
	defer file.Close()
	scanner := bufio.NewScanner(file)
	var current *cpuTimes
	cores := 0
	for scanner.Scan() {
		fields := strings.Fields(scanner.Text())
		if len(fields) == 0 {
			continue
		}
		if fields[0] == cpuSampleWindow {
			current = parseCPUTimes(fields[1:])
		} else if strings.HasPrefix(fields[0], "cpu") {
			cores++
		}
	}
	if err := scanner.Err(); err != nil || current == nil {
		return 0, cores, err
	}
	cpuSampleMutex.Lock()
	percent := float64(0)
	if previousCPUSample != nil {
		idleDelta := current.idle - previousCPUSample.idle
		totalDelta := current.total - previousCPUSample.total
		if totalDelta > 0 {
			percent = float64(totalDelta-idleDelta) / float64(totalDelta) * percentScale
		}
	}
	previousCPUSample = current
	cpuSampleMutex.Unlock()
	return percent, cores, nil
}

// parseCPUTimes 从 /proc/stat 的 cpu 行解析出空闲与总时间片，返回局部计算值。
// 字段顺序固定：user nice system idle iowait irq softirq steal guest guest_nice。
func parseCPUTimes(fields []string) *cpuTimes {
	var total uint64
	var idle uint64
	for index, field := range fields {
		value, err := strconv.ParseUint(field, 10, 64)
		if err != nil {
			continue
		}
		total += value
		if index == 3 {
			idle = value
			// iowait 也算空闲，一并加上更贴近实际占用。
			if len(fields) > 4 {
				if iowait, waitErr := strconv.ParseUint(fields[4], 10, 64); waitErr == nil {
					idle += iowait
				}
			}
		}
	}
	return &cpuTimes{idle: idle, total: total}
}

// readMemoryUsage 从 /proc/meminfo 读 MemTotal 与 MemAvailable，算出已用比例。
// 用 Available 而非 Free：缓冲区/页缓存对应用可用，Free 会严重低估可用内存。
func readMemoryUsage() (float64, uint64, uint64, error) {
	file, err := os.Open(procMemInfoPath)
	if err != nil {
		return 0, 0, 0, err
	}
	defer file.Close()
	var totalKB, availableKB uint64
	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		fields := strings.Fields(scanner.Text())
		if len(fields) < 2 {
			continue
		}
		value, parseErr := strconv.ParseUint(fields[1], 10, 64)
		if parseErr != nil {
			continue
		}
		switch fields[0] {
		case "MemTotal:":
			totalKB = value
		case "MemAvailable:":
			availableKB = value
		}
	}
	if totalKB == 0 {
		return 0, 0, 0, scanner.Err()
	}
	usedBytes := (totalKB - availableKB) * bytesPerKilobyte
	totalBytes := totalKB * bytesPerKilobyte
	percent := float64(totalKB-availableKB) / float64(totalKB) * percentScale
	return percent, usedBytes, totalBytes, nil
}

// readDiskUsage 用 statfs 读目标路径所在文件系统的容量。
func readDiskUsage(path string) (float64, uint64, uint64, error) {
	var stat syscall.Statfs_t
	if err := syscall.Statfs(path, &stat); err != nil {
		return 0, 0, 0, err
	}
	total := stat.Blocks * uint64(stat.Bsize)
	used := total - stat.Bfree*uint64(stat.Bsize)
	// 百分比必须与展示的 used/total 同口径：曾用 used/(total-Bavail) 作分母
	// （扣掉 root 保留 5%），分子却含 root 保留空间，导致百分比系统性虚高甚至超过 100%，
	// 与同屏显示的 "27.9 GB / 30.7 GB" 自相矛盾。
	percent := float64(0)
	if total > 0 {
		percent = float64(used) / float64(total) * percentScale
	}
	return percent, used, total, nil
}

// readLoadAverage 读 1/5/15 分钟负载。
func readLoadAverage() []float64 {
	content, err := os.ReadFile(procLoadAvgPath)
	if err != nil {
		return []float64{}
	}
	fields := strings.Fields(string(content))
	loads := make([]float64, 0, 3)
	for index := 0; index < 3 && index < len(fields); index++ {
		value, parseErr := strconv.ParseFloat(fields[index], 64)
		if parseErr == nil {
			loads = append(loads, value)
		}
	}
	return loads
}
