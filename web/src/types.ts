export interface Position { x: number; y: number; z: number }

export interface Port {
  port_id: string;
  ui_label: string;
  kind: string;
  guest_iface: string;
  pci_addr: string;
  mac: string;
  host_if: string;
  slot: string;
  speed_mbps?: number;
  active_socket?: string;
}

export interface CaeliaNode {
  uid: string;
  name: string;
  type: string;
  subtype?: string;
  profile: string;
  profile_version?: string;
  image?: string;
  boot_priority?: string;
  mac_prefix?: string;
  secure_boot?: boolean;
  unmounted_disks?: string[];
  subnet?: string;
  firmware: string;
  machine: string;
  nic_model: string;
  cpu: number;
  ram_mb: number;
  locked: boolean;
  custom_qemu_opts?: string;
  desired_power: string;
  observed_state: string;
  restart_attempts: number;
  pid?: number;
  position: Position;
  rack_id?: string;
  ports: Port[];
  media_profile?: string;
  rx_dbm?: number;
  power?: string;
  created_at: string;
}

export interface End { node_id: string; port_id: string }

export interface Media {
  profile: string;
  vendor?: string;
  rate_mbps: number;
  tx_dbm: number;
  rx_dbm: number;
  loss_db: number;
  rx_sensitivity_dbm: number;
  flapping: boolean;
  delay_ms?: number;
  loss_pct?: number;
}

export interface Link {
  id: string;
  name?: string;
  source: End;
  target: End;
  media: Media;
  color?: string;
  state: string;
}

export interface Rack {
  id: string;
  name: string;
  x: number; y: number; width: number; height: number;
  color?: string;
  node_ids: string[];
}

export interface Shape {
  id: string;
  kind: string;
  x: number; y: number;
  width?: number; height?: number;
  text?: string;
  color?: string;
  bg_color?: string;
  border_style?: string;
}

export interface Profile {
  id: string;
  label: string;
  type: string;
  subtype?: string;
  firmware: string;
  machine: string;
  nic_model: string;
  image: string;
  cpu: number;
  ram_mb: number;
  locked: boolean;
  addable_pcie?: boolean;
  ports: { ui_label: string; kind: string; guest_iface: string; slot: string }[];
}

export interface Workspace {
  schema_version: string;
  workspace_name: string;
  nodes: CaeliaNode[];
  links: Link[];
  racks: Rack[];
  shapes: Shape[];
  profiles?: Profile[];
  host?: { cpu_count: number; ram_mb?: number; kvm: boolean; networking: boolean; networking_mode?: string };
}

export interface Telemetry {
  cpu_percent: number;
  ram_mb: number;
  rx_bytes: number;
  tx_bytes: number;
  guest_agent: boolean;
  uptime_sec: number;
}

export interface CaeliaEvent {
  id: number;
  kind: string;
  node_uid?: string;
  message: string;
  created_at: string;
}

export interface ArchiveInfo {
  name: string;
  size: number;
  modified_at: string;
}
