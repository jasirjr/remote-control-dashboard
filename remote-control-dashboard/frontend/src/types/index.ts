export type ActivityLog = {
  id: string;
  startTime: string;
  endTime: string | null;
  duration: string | null;
};

export type Control = {
  id: string;
  control_number: number;
  name: string;
  type: "light" | "fan" | "pump" | "generic";
  isOn: boolean;
  hasSensing: boolean;
  isActualOn: boolean;
  lastQueued: string;
  history: ActivityLog[];
};

export type Datalogger = {
  id: string;
  name: string;
  location: string;
  status: "online" | "offline";
  lastSync: string;
  controls: Control[];
};