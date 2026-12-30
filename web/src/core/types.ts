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

// 一个目录项，对应 GET /api/files 的 entries 数组项。
export interface FileEntry {
  name: string;
  // dir / file / link / other，由后端按权限串首字符判定。
  type: string;
  size_bytes: number;
  mode: string;
  owner: string;
  modified: string;
}

// 一次列目录的结果，对应 GET /api/files。
export interface DirectoryListing {
  path: string;
  // 上级目录路径；根目录的上级仍是根。
  parent: string;
  entries: FileEntry[];
}

// 读取文本文件的结果，对应 GET /api/files/content。
export interface TextFileResult {
  path: string;
  content: string;
  size_bytes: number;
  // 超过 1MB 时后端不返回内容，只给大小。
  too_large: boolean;
  // 含 NUL 字节判定为二进制，不返回内容。
  binary: boolean;
}

// 外观偏好，对应 GET/PUT /api/prefs；由后端 JSON 权威存储，前端纯消费。
export interface Preferences {
  font_family: string;
  font_size: number;
  line_height: number;
  // solid | image | animated-gradient | animated-grid
  background_mode: string;
  // 上传背景图的资源路径（/assets/backgrounds/...）
  background_image: string;
  // 背景模糊像素 0–24
  background_blur: number;
  // 背景透明度 0.1–1.0
  background_opacity: number;
  // 暗色蒙版 0–0.8，保证背景图上文字可读
  background_overlay: number;
  // 终端文字颜色（#rrggbb）；空串表示沿用主题默认前景色
  text_color: string;
  // 开启后把 ANSI 16 色也统一成 text_color；默认关闭保留 ls/vim 语义配色
  text_color_override_ansi: boolean;
  // 终端文字描边开关（DOM 渲染器下由文本层 text-shadow 实现）
  text_stroke_enabled: boolean;
  // 描边颜色（#rrggbb）
  text_stroke_color: string;
  // 描边粗细（px，0–2）；0 表示无描边
  text_stroke_width: number;
  // 触摸按键栏显示：auto 仅触摸设备 / on 始终显示 / off 隐藏
  touch_keybar_mode: string;
}

// 上传响应，对应 POST /api/upload/font 与 /api/upload/background。
export interface UploadResponse {
  name: string;
  path: string;
  content_type: string;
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
