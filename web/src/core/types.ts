// 与后端 /api/term、/api/auth/rotate 的 JSON 契约一一对应，字段名不做前端侧改写。
export interface RotateTokenResponse {
  token: string;
}

export interface SessionSpec {
  host: string;
  port: number;
  username: string;
  password: string;
  private_key_path: string;
  term: string;
}

export interface TermCreateRequest {
  term_id: string;
  session: SessionSpec;
  columns: number;
  rows: number;
}

export interface TerminalCreateResponse {
  term_id: string;
  status: string;
}

// 服务端持久化的会话元数据，对应 GET /api/terms。
// 所有浏览器共享这一份列表，不再依赖各浏览器 localStorage。
export interface StoredSession {
  term_id: string;
  host: string;
  port: number;
  username: string;
  auth_type: string;
  private_key_path: string;
  term: string;
  status: string;
  created_at: string;
}

// 一块挂载盘的容量信息，对应 GET /api/system/stats 的 disks 数组项。
// 多盘 NAS（群晖每块盘一个 /volumeN）逐块展示，同设备多挂载点已由后端去重。
export interface Disk {
  device: string;
  mount_point: string;
  total_bytes: number;
  used_bytes: number;
  percent: number;
}

// 网关本机或目标主机的系统状态，对应 GET /api/system/stats。
export interface SystemStats {
  cpu_percent: number;
  cpu_cores: number;
  memory_percent: number;
  memory_used_bytes: number;
  memory_total_bytes: number;
  disk_percent: number;
  disk_used_bytes: number;
  disk_total_bytes: number;
  disk_path: string;
  disks: Disk[];
  load_average: number[];
}

// 一条 SSH 操作轨迹，对应 GET /api/traces。
export interface TraceRecord {
  trace_id: string;
  term_id: string;
  host: string;
  actor: string;
  command: string;
  cwd: string;
  started_at: string;
  ended_at: string;
  duration_ms: number;
  exit_code: number;
  stdout: string;
  rejected?: boolean;
  block_rule?: string;
  seq: number;
  chain_hash: string;
}
