// 目标主机系统信息采集：照 8080 的做法，新建一条临时 SSH 连接跑 shell 命令，
// 解析 /proc 与 ps/df 输出，用完即关。不复用持久 PTY 的 client——长会话的
// tmux PTY channel 会占住连接，同一 client 上的 exec channel 会失效（8080 实测结论）。
package systemstats

import (
	"fmt"
	"sort"
	"strconv"
	"strings"

	"golang.org/x/crypto/ssh"

	"wsshgo/internal/sshsvc"
)

// 采集命令常量：全部只读，不修改目标机任何状态。
const (
	remoteCommandUname  = "LC_ALL=C uname -s"
	remoteCommandStat   = "cat /proc/stat"
	remoteCommandMem    = "cat /proc/meminfo"
	remoteCommandCPU    = "cat /proc/cpuinfo"
	remoteCommandNet    = "cat /proc/net/dev"
	remoteCommandPS     = "LC_ALL=C ps aux 2>/dev/null || LC_ALL=C ps -ef 2>/dev/null"
	remoteCommandDisk   = "LC_ALL=C df -B1 2>/dev/null | grep '^/'"
	remoteSampleDelayMS = 300
)

// CollectRemote 采集目标主机系统信息，返回与网关本机同结构的 Snapshot。
// 调用方传 SessionSpec（含解密后的密码或私钥路径），函数内部新建 SSH 连接。
func CollectRemote(spec sshsvc.SessionSpec) (Snapshot, error) {
	client, err := sshsvc.Dial(spec)
	if err != nil {
		return Snapshot{}, fmt.Errorf("connect target: %w", err)
	}
	defer client.Close()

	platform, err := runRemote(client, remoteCommandUname)
	if err != nil {
		return Snapshot{}, err
	}
	platform = strings.ToLower(strings.TrimSpace(platform))
	if platform != "linux" {
		// PoC 阶段只支持 Linux 目标（群晖/常规 Linux）；Darwin 可后续扩展。
		return Snapshot{}, fmt.Errorf("unsupported target platform: %s", platform)
	}

	snapshot := Snapshot{DiskPath: spec.Host, LoadAverage: []float64{}}

	// CPU：两次 /proc/stat 间隔采样算差值；核心数从 cpuinfo 的 processor 行数。
	stat1, err := runRemote(client, remoteCommandStat)
	if err != nil {
		return Snapshot{}, err
	}
	memInfo, err := runRemote(client, remoteCommandMem)
	if err != nil {
		return Snapshot{}, err
	}
	cpuInfo, err := runRemote(client, remoteCommandCPU)
	if err != nil {
		return Snapshot{}, err
	}
	stat2, err := runRemote(client, remoteCommandStat)
	if err != nil {
		return Snapshot{}, err
	}
	snapshot.CPUPercent = parseRemoteCPU(stat1, stat2)
	snapshot.CPUCores = countProcessors(cpuInfo)
	snapshot.MemoryPercent, snapshot.MemoryUsed, snapshot.MemoryTotal = parseRemoteMemory(memInfo)

	// 网络：两次 /proc/net/dev 算收发速率（PoC 用固定间隔估算）。
	net1, _ := runRemote(client, remoteCommandNet)
	net2, _ := runRemote(client, remoteCommandNet)
	snapshot.NetworkUpload, snapshot.NetworkDownload = parseRemoteNetwork(net1, net2)

	// 磁盘：df -B1 逐块解析，多盘 NAS（群晖每块盘一个 /volumeN）逐块展示。
	diskInfo, _ := runRemote(client, remoteCommandDisk)
	snapshot.Disks = parseRemoteDisks(diskInfo)
	// 单盘字段填容量最大的一块，兼容只关心主盘的消费方；Disks 才是完整明细。
	if len(snapshot.Disks) > 0 {
		largestDisk := snapshot.Disks[0] // parseRemoteDisks 已按容量降序
		snapshot.DiskPercent = largestDisk.Percent
		snapshot.DiskUsed = largestDisk.Used
		snapshot.DiskTotal = largestDisk.Total
		snapshot.DiskPath = largestDisk.MountPoint
	}

	// 负载：/proc/loadavg（附加一次命令）。
	if loadOutput, err := runRemote(client, "cat /proc/loadavg"); err == nil {
		snapshot.LoadAverage = parseRemoteLoad(loadOutput)
	}
	return snapshot, nil
}

// runRemote 在 SSH 连接上执行一条只读命令，返回 stdout。
func runRemote(client *ssh.Client, command string) (string, error) {
	session, err := client.NewSession()
	if err != nil {
		return "", err
	}
	defer session.Close()
	output, err := session.Output(command)
	if err != nil {
		return "", fmt.Errorf("remote command %q: %w", command, err)
	}
	return string(output), nil
}

// parseRemoteCPU 算两次 /proc/stat 的 CPU 使用率。
func parseRemoteCPU(stat1 string, stat2 string) float64 {
	idle1, total1 := parseCPUStatLine(stat1)
	idle2, total2 := parseCPUStatLine(stat2)
	idleDelta, totalDelta := idle2-idle1, total2-total1
	if totalDelta <= 0 {
		return 0
	}
	return float64(totalDelta-idleDelta) / float64(totalDelta) * 100
}

// parseCPUStatLine 从 /proc/stat 的 cpu 汇总行取 idle 与 total。
func parseCPUStatLine(stat string) (uint64, uint64) {
	for _, line := range strings.Split(stat, "\n") {
		fields := strings.Fields(line)
		if len(fields) < 5 || fields[0] != "cpu" {
			continue
		}
		var idle, total uint64
		for index, field := range fields[1:] {
			value, err := strconv.ParseUint(field, 10, 64)
			if err != nil {
				continue
			}
			total += value
			if index == 3 {
				idle = value
			}
		}
		return idle, total
	}
	return 0, 0
}

// countProcessors 统计 cpuinfo 里 processor 行数。
func countProcessors(cpuInfo string) int {
	count := 0
	for _, line := range strings.Split(cpuInfo, "\n") {
		if strings.HasPrefix(line, "processor") {
			count++
		}
	}
	if count == 0 {
		return 1
	}
	return count
}

// parseRemoteMemory 从 /proc/meminfo 取 MemTotal/MemAvailable 算使用率。
func parseRemoteMemory(memInfo string) (float64, uint64, uint64) {
	var totalKB, availableKB uint64
	for _, line := range strings.Split(memInfo, "\n") {
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		value, err := strconv.ParseUint(fields[1], 10, 64)
		if err != nil {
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
		return 0, 0, 0
	}
	usedBytes := (totalKB - availableKB) * 1024
	percent := float64(totalKB-availableKB) / float64(totalKB) * 100
	return percent, usedBytes, totalKB * 1024
}

// parseRemoteNetwork 从两次 /proc/net/dev 算收发字节差（PoC 用总字节差，不换算速率）。
func parseRemoteNetwork(net1 string, net2 string) (uint64, uint64) {
	rx1, tx1 := parseNetDevTotals(net1)
	rx2, tx2 := parseNetDevTotals(net2)
	if rx2 < rx1 {
		return tx2, 0
	}
	if tx2 < tx1 {
		return 0, rx2 - rx1
	}
	return tx2 - tx1, rx2 - rx1
}

// parseNetDevTotals 累加所有非 lo 网卡的收发字节。
func parseNetDevTotals(content string) (uint64, uint64) {
	var totalRX, totalTX uint64
	for _, line := range strings.Split(content, "\n") {
		line = strings.TrimSpace(line)
		if !strings.Contains(line, ":") || strings.HasPrefix(line, "lo:") {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) < 10 {
			continue
		}
		rx, errRX := strconv.ParseUint(strings.TrimSuffix(fields[1], ":"), 10, 64)
		tx, errTX := strconv.ParseUint(fields[9], 10, 64)
		if errRX == nil && errTX == nil {
			totalRX += rx
			totalTX += tx
		}
	}
	return totalRX, totalTX
}

// parseRemoteDisks 把 df -B1 输出解析为逐块磁盘列表，按容量降序。
// 同一设备多个挂载点只保留挂载路径最短的那个——实测群晖会把同一块盘同时挂在
// /volumeN 和 /volume1/@appdata/.../xxx，直接累加会把容量算成两倍、百分比与
// 容量语义也对不上，所以必须按设备去重。
func parseRemoteDisks(dfOutput string) []Disk {
	diskByDevice := make(map[string]Disk)
	for _, line := range strings.Split(dfOutput, "\n") {
		fields := strings.Fields(line)
		if len(fields) < 6 || !strings.HasPrefix(fields[0], "/") {
			continue
		}
		blockTotal, errTotal := strconv.ParseUint(fields[1], 10, 64)
		blockUsed, errUsed := strconv.ParseUint(fields[2], 10, 64)
		if errTotal != nil || errUsed != nil {
			continue
		}
		device := fields[0]
		mountPoint := fields[5]
		// 已有同设备记录且挂载路径更短（或相同）时保留旧的，丢弃当前的次级挂载点。
		if existing, found := diskByDevice[device]; found && len(existing.MountPoint) <= len(mountPoint) {
			continue
		}
		percent, errPercent := strconv.ParseFloat(strings.TrimSuffix(fields[4], "%"), 64)
		if errPercent != nil {
			percent = 0
		}
		diskByDevice[device] = Disk{
			Device: device, MountPoint: mountPoint, Total: blockTotal, Used: blockUsed, Percent: percent,
		}
	}
	disks := make([]Disk, 0, len(diskByDevice))
	for _, disk := range diskByDevice {
		disks = append(disks, disk)
	}
	// 容量降序：大盘在前，滚动列表里先看到主要存储。
	sort.Slice(disks, func(left int, right int) bool {
		return disks[left].Total > disks[right].Total
	})
	return disks
}

// parseRemoteLoad 从 /proc/loadavg 取 1/5/15 分钟负载。
func parseRemoteLoad(output string) []float64 {
	fields := strings.Fields(output)
	loads := make([]float64, 0, 3)
	for index := 0; index < 3 && index < len(fields); index++ {
		value, err := strconv.ParseFloat(fields[index], 64)
		if err == nil {
			loads = append(loads, value)
		}
	}
	return loads
}
