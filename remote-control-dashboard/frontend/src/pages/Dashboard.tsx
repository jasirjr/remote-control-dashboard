import { useState, useEffect, useRef } from "react";
import { useParams } from 'react-router-dom';
import { Card, CardContent } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { Lightbulb, Fan, Cpu, Clock, History, Power, Server, Database, Search, ChevronDown, Download, FileText, FileSpreadsheet, File, Sun, Moon, X, LogOut } from "lucide-react";
import { jsPDF } from "jspdf";
import { utils, writeFile } from "xlsx";
// API contract: the backend computes both fields from the database.
type Command = 'ON' | 'OFF';
type DashboardControl = {
  id: string; control_number: number; name: string; type: string;
  isActualOn: boolean; statusKnown: boolean; isPending: boolean;
  requestedCommand: Command | null; hasSensing: boolean;
  history: Array<{ id: string; startTime: string; endTime?: string; duration: string }>;
};
type DashboardLogger = {
  id: string; name: string; status: string;
  lastSync: string; controls: DashboardControl[];
};
type ApiControl = {
  control_id: number; control_number: number; control_name: string;
  sensing_meter_primary_id?: number | null; sensing_column_name?: string | null;
  isActualOn: boolean | null; isPending: boolean; requestedCommand: Command | null;
};
type Status = Pick<ApiControl, 'control_id' | 'isActualOn' | 'isPending' | 'requestedCommand'>;
const API = window.location.origin;
function assertStatus(value: any): asserts value is Status {
  if (!value || typeof value.control_id !== 'number' ||
      (value.isActualOn !== null && typeof value.isActualOn !== 'boolean') ||
      typeof value.isPending !== 'boolean' ||
      ![null, 'ON', 'OFF'].includes(value.requestedCommand)) {
    throw new Error('Backend must return control_id, isActualOn, isPending and requestedCommand');
  }
}
function controlType(name: string): string {
  const n = name.toLowerCase();
  return n.includes('light') ? 'light' : n.includes('fan') ? 'fan' :
    ['pump', 'compressor', 'ahu'].some(x => n.includes(x)) ? 'pump' : 'generic';
}
const formatIST = (date: string | null) => {
  if (!date) return '';

  // MySQL DATETIME values are returned as plain timestamp strings.
  // Preserve their recorded clock time instead of converting UTC to IST again.
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(date.trim());

  if (match) {
    const [, year, month, day, hour, minute, second] = match;
    const hourNumber = Number(hour);
    const hour12 = hourNumber % 12 || 12;

    return `${day}/${month}/${year}, ${String(hour12).padStart(2, '0')}:${minute}:${second} ${hourNumber >= 12 ? 'pm' : 'am'}`;
  }

  // Fallback for timestamps with an explicit timezone.
  return new Date(date).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  });
};
export default function Dashboard() {
  const { client } = useParams<{ client: string }>()
  const dbName = client?.trim() ?? ''
  const [dataloggers, setDataloggers] = useState<DashboardLogger[]>([])
  const [selectedMeterIds, setSelectedMeterIds] = useState<string[]>([])
  const [isBulkSubmitting, setIsBulkSubmitting] = useState(false)
  const [controlSearch, setControlSearch] = useState("")
  const [isBulkOpen, setIsBulkOpen] = useState(false)
  const [isExportOpen, setIsExportOpen] = useState(false)
  const [selectedControlId, setSelectedControlId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const submitting = useRef(new Set<string>())
  const latestLoggers = useRef<DashboardLogger[]>([])
  const detailTarget = dataloggers.flatMap(dl => dl.controls).find(c => c.id === selectedControlId) ?? null
  const [isSidebarVisible, setIsSidebarVisible] = useState(false)
  const [theme, setTheme] = useState<"light" | "dark">("light")
  const [isSyncing, setIsSyncing] = useState(false)
  const [lastPollingTime, setLastPollingTime] = useState("Waiting for update")
  useEffect(() => {
    let active = true
    setDataloggers([])
    setSelectedControlId(null)
    const load = async () => {
      try {
        const token = sessionStorage.getItem('token')
        if (!token) throw new Error('Please log in again')
        const response = await fetch(`${API}/api/meters`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ client: dbName, token })
        })
        const result = await response.json().catch(() => null)
          if (!response.ok || !result?.success) {
            throw new Error(
              typeof result?.error === 'string'
                ? result.error
                : `Meter request failed (${response.status})`
            )
          }
          if (!Array.isArray(result.data)) {
            throw new Error('Invalid control data returned by backend')
          }
        const mapped: DashboardLogger[] = result.data.map((gateway: any) => ({
          id: String(gateway.comport),
          name: gateway.gateway_name || `Gateway ${gateway.comport}`,
          status: 'online',
          lastSync: 'Just now',
          controls: (gateway.controls || []).map((c: ApiControl) => {
            assertStatus(c)
            return {
              id: String(c.control_id), control_number: c.control_number,
              name: c.control_name, type: controlType(c.control_name),
              hasSensing: !!c.sensing_column_name && !!c.sensing_meter_primary_id,
              isActualOn: c.isActualOn === true, statusKnown: c.isActualOn !== null,
              isPending: c.isPending, requestedCommand: c.requestedCommand,
              history: []
            }
          })
        }))
        if (active) { setDataloggers(mapped); setError(null) }
      } catch (e) {
        if (active) { setDataloggers([]); setError((e as Error).message) }
      }
    }
    void load()
    return () => { active = false }
  }, [dbName])
  useEffect(() => { latestLoggers.current = dataloggers }, [dataloggers])
  useEffect(() => {
    if (theme === "dark") {
      document.documentElement.classList.add("dark")
    } else {
      document.documentElement.classList.remove("dark")
    }
  }, [theme])
  const toggleTheme = () => setTheme(prev => prev === "light" ? "dark" : "light")
  useEffect(() => {
    if (window.innerWidth >= 768) setIsSidebarVisible(true)
    let ws: WebSocket | null = null
    let timer: ReturnType<typeof setInterval> | undefined
    let retry: ReturnType<typeof setTimeout> | undefined
    let active = true
    const connect = () => {
      ws = new WebSocket(`${API.replace(/^http/, 'ws')}/ws`)
      ws.onopen = () => {
        const poll = () => {
          const comports = latestLoggers.current.map(d => d.id)
          if (comports.length && ws?.readyState === WebSocket.OPEN) {
            setIsSyncing(true)
            ws.send(JSON.stringify({
              type: 'status_request',
              client: dbName,
              token: sessionStorage.getItem('token'),
              comports
            }))
          }
        }
        poll()
        timer = setInterval(poll, 5000)
      }
      ws.onmessage = event => {
        try {
          const result = JSON.parse(event.data)
          if (!result.success) {
              throw new Error(
                typeof result.error === 'string'
                  ? result.error
                  : 'Status request failed'
              )
            }
            if (!Array.isArray(result.data)) {
              throw new Error('Invalid status data returned by backend')
            }
          const updates = new Map<string, Status>()
          for (const row of result.data) { assertStatus(row); updates.set(String(row.control_id), row) }
          setDataloggers(loggers => loggers.map(logger => ({
            ...logger,
            controls: logger.controls.map(control => {
              const row = updates.get(control.id)
              return row ? {
                ...control, isActualOn: row.isActualOn === true, statusKnown: row.isActualOn !== null,
                // Keep the local lock until the backend sees the queued command.
                isPending: row.isPending || submitting.current.has(control.id),
                requestedCommand: row.isPending ? row.requestedCommand : control.requestedCommand
              } : control
            })
          })))
          setLastPollingTime(new Date().toLocaleTimeString())
          setError(null)
        } catch (e) { setError((e as Error).message) }
        finally { setIsSyncing(false) }
      }
      ws.onerror = () => { setError('Live status connection failed'); setIsSyncing(false) }
      ws.onclose = () => {
        if (timer) clearInterval(timer)
        if (active) retry = setTimeout(connect, 5000)
      }
    }
    connect()
    return () => {
      active = false
      if (timer) clearInterval(timer)
      if (retry) clearTimeout(retry)
      if (ws) { ws.onclose = null; ws.close() }
    }
  }, [dbName])
  const filteredDataloggers = dataloggers
  .map(logger => ({
    ...logger,
    controls: logger.controls.filter(control =>
      control.name
        .toLowerCase()
        .includes(controlSearch.trim().toLowerCase())
    ),
  }))
  .filter(logger => logger.controls.length > 0);
  const toggleControl = async (dataloggerId: string, controlId: string, newState: boolean) => {
    const control = dataloggers.find(dl => dl.id === dataloggerId)?.controls.find(c => c.id === controlId)
    if (!control || !control.hasSensing || !control.statusKnown || control.isPending || submitting.current.has(controlId) || !!error) return
    if (control.isActualOn === newState) return
    const commandType: Command = newState ? 'ON' : 'OFF'
    submitting.current.add(controlId)
    setDataloggers(loggers => loggers.map(dl => ({
      ...dl, controls: dl.controls.map(c => c.id === controlId ?
        { ...c, isPending: true, requestedCommand: commandType } : c)
    })))
    try {
      const response = await fetch(`${API}/api/controls/send-command`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            client: dbName,
            token: sessionStorage.getItem('token'),
            control_id: Number(controlId),
            command_type: commandType
          })
      })
      const result = await response.json()
      if (!response.ok || !result.success) {
        throw new Error(
          result.error || result.message || 'Command was not queued'
        )
}
      // Backend must atomically reject duplicate commands and return success only after insertion.
    } catch (e) {
      setError((e as Error).message)
      setDataloggers(loggers => loggers.map(dl => ({
        ...dl, controls: dl.controls.map(c => c.id === controlId ?
          { ...c, isPending: false, requestedCommand: null } : c)
      })))
    } finally {
      submitting.current.delete(controlId)
    }
  }
  useEffect(() => {
    setSelectedMeterIds([])
    setIsBulkOpen(false)
  }, [dbName])
  const bulkMeters = dataloggers.flatMap(logger =>
    logger.controls.map(control => ({ loggerId: logger.id, control }))
  )
  const bulkToggle = async (newState: boolean) => {
    if (isBulkSubmitting || error || selectedMeterIds.length === 0) return
    const selected = new Set(selectedMeterIds)
    setIsBulkOpen(false)
    setIsBulkSubmitting(true)
    try {
      for (const { loggerId, control } of bulkMeters) {
        if (selected.has(control.id) && control.hasSensing &&
            control.statusKnown && !control.isPending &&
            control.isActualOn !== newState) {
          await toggleControl(loggerId, control.id, newState)
        }
      }
    } finally {
      setIsBulkSubmitting(false)
    }
  }
  const exportHistory = (format: 'csv' | 'excel' | 'pdf') => {
    if (!detailTarget) return;
    const history = detailTarget.history;
    const fileName = `${detailTarget.name}_history_${new Date().toISOString().split('T')[0]}`;
    if (format === 'csv' || format === 'excel') {
      const headers = ["ID", "Start Time", "End Time", "Duration"];
      const data = history.map((h: any) => [h.id, h.startTime, h.endTime || "Active Now", h.duration]);
      if (format === 'csv') {
        const csvContent = [headers, ...data].map(e => e.join(",")).join("\n");
        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const link = document.createElement("a");
        const url = URL.createObjectURL(blob);
        link.setAttribute("href", url);
        link.setAttribute("download", `${fileName}.csv`);
        link.style.visibility = 'hidden';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
      } else {
        const worksheet = utils.json_to_sheet(history.map((h: any) => ({
          ID: h.id,
          "Start Time": h.startTime,
          "End Time": h.endTime || "Active Now",
          Duration: h.duration
        })));
        const workbook = utils.book_new();
        utils.book_append_sheet(workbook, worksheet, "History");
        writeFile(workbook, `${fileName}.xlsx`);
      }
    } else if (format === 'pdf') {
      const doc = new jsPDF();
      doc.setFontSize(18);
      doc.text(`Activity History: ${detailTarget.name}`, 14, 22);
      doc.setFontSize(11);
      doc.setTextColor(100);
      doc.text(`Generated on: ${new Date().toLocaleString()}`, 14, 30);
      const headers = ["ID", "Start Time", "End Time", "Duration"];
      let y = 40;
      doc.setFontSize(10);
      doc.setTextColor(0);
      doc.text(headers.join(" | "), 14, y);
      y += 2;
      doc.line(14, y, 196, y);
      y += 8;
      history.forEach((h: any) => {
        const row = [h.id, h.startTime, h.endTime || "Active Now", h.duration];
        doc.text(row.join(" | "), 14, y);
        y += 7;
        if (y > 280) {
          doc.addPage();
          y = 20;
        }
      });
      doc.save(`${fileName}.pdf`);
    }
    setIsExportOpen(false);
  };
  const getControlIcon = (type: string, isOn: boolean) => {
    switch (type) {
      case "light": return <Lightbulb className={`w-4 h-4 ${isOn ? "text-yellow-500" : "text-slate-400"}`} />
      case "fan": return <Fan className={`w-4 h-4 ${isOn ? "text-blue-500 animate-spin-slow" : "text-slate-400"}`} />
      case "pump": return <Cpu className={`w-4 h-4 ${isOn ? "text-emerald-500" : "text-slate-400"}`} />
      default: return <Power className={`w-4 h-4 ${isOn ? "text-slate-900" : "text-slate-400"}`} />
    }
  }
  const loadControlHistory = async (controlId: string) => {
    try {
      const token = sessionStorage.getItem('token');

      const response = await fetch(`${API}/api/controls/history`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client: dbName,
          token,
          control_id: Number(controlId),
        }),
      });

      if (!response.ok) {
        throw new Error('Failed to load control history');
      }

      const result = await response.json();

      const history = (result.history || []).map((log: any, index: number) => ({
        id: String(index + 1),
        startTime: formatIST(log.created_date),
        endTime: log.ack_date ? formatIST(log.ack_date) : undefined,
        duration: log.ack_date ? 'Completed' : 'Pending',
        command: log.description?.includes('OFF') ? 'OFF' :
                log.description?.includes('ON') ? 'ON' : 'UNKNOWN',
      }));

      setDataloggers(previous =>
        previous.map(logger => ({
          ...logger,
          controls: logger.controls.map(control =>
            control.id === controlId
              ? { ...control, history }
              : control
          ),
        }))
      );

    } catch (error) {
      console.error('History loading error:', error);
      setError('Could not load control history');
    }
  };
  const handleSelectHistory = (data: DashboardControl) => {
    setSelectedControlId(data.id)
    setIsSidebarVisible(true)
    loadControlHistory(data.id)
  }
  const handleLogout = () => {
    sessionStorage.removeItem('token');
    sessionStorage.removeItem('client');
    window.location.href = `/${encodeURIComponent(client ?? '')}`;
  }
  return (
    <div className="flex flex-col h-screen w-full bg-slate-200 dark:bg-slate-900 text-slate-900 dark:text-[#e9edef] font-sans transition-colors duration-300 overflow-hidden">
      {/* Header Section */}
      <header className="min-h-[64px] h-auto flex flex-row items-center justify-between px-4 sm:px-8 py-3 sm:py-0 bg-[#075e54] dark:bg-[#202c33] border-b border-[#054d44] dark:border-[#182229] flex-shrink-0 shadow-md transition-colors duration-300 z-[60] relative">
        <div className="flex items-center gap-3 sm:gap-4 flex-1 min-w-0">
          <div className="hidden md:flex w-10 h-10 bg-[#128c7e] dark:bg-[#2a3942] border border-[#25d366]/20 dark:border-white/10 rounded-lg items-center justify-center shadow-sm cursor-pointer hover:bg-[#075e54] dark:hover:bg-[#111b21] transition-colors flex-shrink-0" onClick={() => setIsSidebarVisible(!isSidebarVisible)}>
            <Server className="w-6 h-6 text-white" />
          </div>
          <div className="flex md:hidden w-8 h-8 sm:w-10 sm:h-10 bg-[#128c7e] dark:bg-[#2a3942] rounded-lg items-center justify-center shadow-sm flex-shrink-0">
            <Server className="w-4 h-4 sm:w-6 sm:h-6 text-white" />
          </div>
          <div className="min-w-0">
            <h1 className="text-base sm:text-lg font-bold tracking-tight truncate text-white">Datalogger Network</h1>
            <p className="text-[9px] sm:text-[10px] uppercase tracking-widest text-[#25d366] dark:text-[#00a884] font-bold truncate">Enterprise Monitoring System ({dbName.toUpperCase()})</p>
          </div>
        </div>
        <div className="flex items-center gap-3 sm:gap-4 flex-shrink-0">
          <div className="hidden sm:flex flex-col items-end mr-2">
            <span className="text-xs font-medium text-white/80">Last status check:{lastPollingTime}</span>
            <span className="text-[10px] text-[#25d366] dark:text-[#00a884] font-bold">{dataloggers.length} Configured gateways</span>
          </div>
          {/* Theme Toggle */}
          <button
            onClick={toggleTheme}
            className="flex items-center justify-center w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 text-white transition-colors flex-shrink-0"
            title="Toggle Theme"
          >
            {theme === "light" ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
          </button>
          {/* Logout Button */}
          <button
            onClick={handleLogout}
            className="group flex items-center justify-center w-8 h-8 rounded-full bg-red-500/20 hover:bg-red-500 transition-colors flex-shrink-0"
            title="Logout"
          >
            <LogOut className="w-4 h-4 text-red-500 group-hover:text-white transition-colors" />
          </button>
        </div>
      </header>
      {/* Toolbar Section */}
      <div className="bg-white dark:bg-[#202c33] border-b border-slate-200 dark:border-[#2a3942] px-4 sm:px-8 py-3 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 transition-colors duration-300 z-[60] relative shadow-sm">
        <div className="hidden sm:flex items-center gap-4 text-xs font-bold text-slate-500 dark:text-[#8696a0] flex-shrink-0">
          <span className="uppercase tracking-widest">Network Controls</span>
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:gap-3 w-full sm:w-auto">
          <input
              type="search"
              aria-label="Search controls by name"
              placeholder="Search controls by name..."
              value={controlSearch}
              onChange={event => setControlSearch(event.target.value)}
              className="w-full sm:w-56 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-white"
            />
          {/* Bulk Actions Dropdown */}
          <div className="relative flex-1 sm:flex-initial">
            <button 
              onClick={() => {
                setIsBulkOpen(!isBulkOpen)
              }}
              className="flex items-center gap-2 px-4 py-2.5 sm:py-2 bg-[#25d366] dark:bg-[#00a884] text-[#075e54] dark:text-[#111b21] rounded-lg shadow-sm hover:bg-[#20bd5c] dark:hover:bg-[#008f6f] transition-all text-xs font-bold w-auto justify-center border border-transparent flex-shrink-0 min-h-[44px] sm:min-h-0"
            >
              <Power className="w-3.5 h-3.5" />
              <span className="whitespace-nowrap">Bulk Actions</span>
              <ChevronDown className={`w-3.5 h-3.5 text-[#075e54]/50 dark:text-[#111b21]/50 transition-transform ${isBulkOpen ? 'rotate-180' : ''}`} />
            </button>
            {isBulkOpen && (
              <>
                <div className="fixed inset-0 z-10" onClick={() => setIsBulkOpen(false)} />
                <div className="absolute right-0 mt-2 w-72 bg-white dark:bg-[#202c33] border border-slate-200 dark:border-[#2a3942] rounded-xl shadow-xl z-[70] overflow-hidden animate-in fade-in zoom-in duration-150 origin-top-right p-1">
                  <div className="px-3 py-2 border-b border-slate-100 dark:border-[#2a3942] mb-1">
                    <p className="text-[9px] font-bold text-slate-400 dark:text-[#8696a0] uppercase tracking-widest">Select meters</p>
                  </div>
                  <div className="max-h-60 overflow-y-auto px-3 py-2 space-y-2">
                    {bulkMeters.map(({ control }) => (
                      <label key={control.id} className="flex items-center gap-2 text-xs text-slate-800 dark:text-white">
                        <input type="checkbox"
                          checked={selectedMeterIds.includes(control.id)}
                          disabled={!control.hasSensing || !control.statusKnown || control.isPending || isBulkSubmitting || !!error}
                          onChange={event => setSelectedMeterIds(ids =>
                            event.target.checked ? [...ids, control.id] : ids.filter(id => id !== control.id)
                          )}
                        />
                        <span>{control.name}{control.isPending ? ' (Pending)' : ''}</span>
                      </label>
                    ))}
                  </div>
                  <button 
                    onClick={() => bulkToggle(true)}
                    disabled={selectedMeterIds.length === 0 || isBulkSubmitting || !!error}
                    className="w-full flex items-center gap-3 px-3 py-2.5 text-xs font-bold text-emerald-600 dark:text-[#00a884] hover:bg-emerald-50 dark:hover:bg-[#182229] rounded-lg transition-colors group"
                  >
                    <div className="w-8 h-8 rounded bg-emerald-100 dark:bg-[#00a884]/20 flex items-center justify-center group-hover:bg-emerald-200 dark:group-hover:bg-[#00a884]/30 transition-colors">
                      <Power className="w-4 h-4" />
                    </div>
                    <span>Turn selected ON</span>
                  </button>
                  <button 
                    onClick={() => bulkToggle(false)}
                    disabled={selectedMeterIds.length === 0 || isBulkSubmitting || !!error}
                    className="w-full flex items-center gap-3 px-3 py-2.5 text-xs font-bold text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-[#182229] rounded-lg transition-colors group"
                  >
                    <div className="w-8 h-8 rounded bg-red-100 dark:bg-red-500/20 flex items-center justify-center group-hover:bg-red-200 dark:group-hover:bg-red-500/30 transition-colors">
                      <Power className="w-4 h-4" />
                    </div>
                    <span>Turn selected OFF</span>
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
      {error && <div role="alert" className="px-6 py-2 bg-red-50 text-red-700 text-sm">{error}</div>}
      <main className="flex-1 flex flex-col md:flex-row relative min-h-0 overflow-hidden">
        {/* Main Content Area: Datalogger Nodes */}
        <div className="flex-1 p-3 sm:p-6 overflow-y-auto custom-scrollbar">
          {/* Removed mx-auto to align the container to the left */}
          <div className={`max-w-5xl grid grid-cols-1 ${isSidebarVisible ? 'xl:grid-cols-2' : 'lg:grid-cols-2'} gap-3 sm:gap-6 transition-all duration-300`}>
            {filteredDataloggers.length === 0 && <p className="text-sm text-slate-600 dark:text-slate-300">No controls available.</p>}
            {filteredDataloggers.map((logger) => (
              <Card key={logger.id} className="flex flex-col h-[550px] lg:h-[420px] shadow-lg border-transparent dark:border-0 bg-white dark:bg-slate-800 overflow-hidden rounded-xl transition-colors duration-300">
              {/* Logger Header */}
              <header className="px-4 sm:px-5 py-3 bg-[#f0f2f5] dark:bg-[#182229] border-b border-slate-200 dark:border-[#2a3942] flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2 sm:gap-0 transition-colors duration-300">
                <div className="flex items-center gap-3">
                  <Database className="w-5 h-5 text-[#128c7e] dark:text-[#00a884]" />
                  <div>
                    <h2 className="font-bold text-slate-800 dark:text-[#e9edef] text-sm leading-tight">{logger.name}</h2>
                    <p className="text-[10px] text-[#128c7e] dark:text-[#00a884] font-bold uppercase tracking-tight">ID: {logger.id}</p>
                  </div>
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
                  <span className="text-[10px] font-bold bg-white dark:bg-slate-700 px-2 py-1 border border-slate-200 dark:border-transparent rounded text-slate-500 dark:text-slate-300 uppercase transition-all duration-300 flex items-center gap-1.5 shadow-sm">
                    {logger.controls.length} Controls
                  </span>
                </div>
              </header>
              <CardContent className="p-0 flex-1 flex flex-col min-h-0">
                {/* Controls Section */}
                <div className="p-4 space-y-3 flex-1 overflow-y-auto custom-scrollbar">
                  <h3 className="text-slate-500 dark:text-slate-400 text-xs font-bold tracking-wider uppercase mb-3 flex items-center gap-2">
                    <Power className="w-3.5 h-3.5" /> Controls
                  </h3>
                  <div className="space-y-2">
                    {logger.controls.map(control => {
                      const isPending = control.isPending;
                      return (
                      <div 
                        key={control.id} 
                        className={`p-3 border rounded-lg flex items-center justify-between transition-all cursor-pointer hover:shadow-md ${detailTarget?.id === control.id ? 'ring-2 ring-slate-900 dark:ring-[#00a884] border-transparent dark:border-transparent' : ''} ${control.isActualOn ? 'bg-emerald-50/50 dark:bg-emerald-900/20 border-emerald-100 dark:border-emerald-800/30' : 'bg-white dark:bg-slate-800 border-slate-100 dark:border-slate-700/50 opacity-60'}`}
                        onClick={() => handleSelectHistory(control)}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <div className={`p-2 rounded border shadow-sm flex-shrink-0 ${control.isActualOn ? 'bg-[#dcf8c6] dark:bg-[#005c4b] border-[#25d366]/30 dark:border-transparent shadow-sm' : 'bg-slate-50 dark:bg-slate-700 border-slate-100 dark:border-transparent'}`}>
                            {getControlIcon(control.type, control.isActualOn)}
                          </div>
                          <div className="min-w-0">
                            <p className={`text-xs font-bold truncate ${control.isActualOn ? 'text-slate-900 dark:text-white' : 'text-slate-500 dark:text-slate-400'}`}>{control.name}</p>
                            <p className={`text-[10px] font-bold uppercase truncate ${control.isActualOn ? (isPending ? 'text-yellow-600 dark:text-yellow-500' : 'text-emerald-600 dark:text-emerald-400') : (isPending ? 'text-yellow-600 dark:text-yellow-500' : 'text-slate-400 dark:text-slate-500')}`}>
                              {isPending ? 'Pending...' : !control.statusKnown ? 'Status unavailable' : (control.isActualOn ? 'Active Now' : 'Inactive')}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 sm:gap-3 flex-shrink-0 ml-2" onClick={e => e.stopPropagation()}>
                          <Button 
                            variant="ghost" 
                            size="sm" 
                            className={`h-7 w-7 p-0 ${detailTarget?.id === control.id ? 'text-[#075e54] dark:text-[#00a884]' : 'text-slate-400 dark:text-[#8696a0] hover:text-[#075e54] dark:hover:text-[#00a884]'}`}
                            onClick={() => handleSelectHistory(control)}
                          >
                            <History className="w-3.5 h-3.5" />
                          </Button>
                          {control.hasSensing ? (
                            <Switch 
                              checked={control.isActualOn}
                              disabled={isPending || !control.statusKnown || !!error || isSyncing}
                              onCheckedChange={(checked) => toggleControl(logger.id, control.id, checked)}
                              className={`
                                ${control.isActualOn ? 'data-[state=checked]:bg-[#25d366] dark:data-[state=checked]:bg-[#00a884]' : ''}
                                ${isPending ? 'data-[state=checked]:bg-yellow-500 data-[state=unchecked]:bg-yellow-500 animate-pulse' : ''}
                              `}
                            />
                          ) : (
                            <span className="text-[9px] text-slate-400 dark:text-slate-500 font-bold uppercase border border-slate-200 dark:border-slate-700 px-1.5 py-0.5 rounded shadow-sm bg-slate-50 dark:bg-slate-800">
                              No Sensor
                            </span>
                          )}
                        </div>
                      </div>
                    )})}
                  </div>
                </div>
              </CardContent>
            </Card>
            ))}
          </div>
        </div>
        {/* Sidebar Activity Log Area - Responsive Right-side Drawer or Grid Column */}
        {isSidebarVisible && detailTarget && (
          <>
            {/* Backdrop for mobile/tablet overlay */}
            <div 
              className="absolute inset-0 bg-slate-900/20 backdrop-blur-sm z-40 md:hidden animate-in fade-in duration-300"
              onClick={() => setIsSidebarVisible(false)}
            />
            <aside className="absolute inset-y-0 right-0 z-[50] w-full sm:w-96 md:static md:w-96 lg:w-[400px] bg-white dark:bg-slate-800 border-l border-slate-200 dark:border-slate-700/50 shadow-2xl md:shadow-none flex flex-col overflow-hidden animate-in slide-in-from-right duration-300 transition-colors">
              <header className="p-4 sm:p-5 border-b border-slate-100 dark:border-[#2a3942] bg-[#f0f2f5] dark:bg-[#182229] flex items-center justify-between flex-shrink-0 transition-colors duration-300">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-[#075e54] dark:bg-[#2a3942] rounded text-white dark:text-[#00a884] shadow-sm">
                  {getControlIcon(detailTarget.type, detailTarget.isActualOn)}
                </div>
                <div>
                  <h2 className="font-bold text-slate-800 dark:text-[#e9edef] text-sm">{detailTarget.name}</h2>
                  <p className="text-[10px] text-[#128c7e] dark:text-[#00a884] font-bold uppercase tracking-wider">Control History</p>
                </div>
              </div>
              <div className="flex items-center gap-1">
                {detailTarget.history.length > 0 && (
                  <div className="relative">
                    <Button 
                      variant="ghost" 
                      size="sm" 
                      className={`h-8 w-8 p-0 transition-colors ${isExportOpen ? 'bg-[#dcf8c6] dark:bg-[#005c4b] text-[#075e54] dark:text-[#00a884]' : 'text-slate-400 dark:text-[#8696a0] hover:text-[#075e54] dark:hover:text-[#00a884]'}`}
                      onClick={() => setIsExportOpen(!isExportOpen)}
                      title="Export History"
                    >
                      <Download className="w-4 h-4" />
                    </Button>
                    {isExportOpen && (
                      <>
                        <div className="fixed inset-0 z-10" onClick={() => setIsExportOpen(false)} />
                        <div className="absolute right-0 mt-2 w-72 bg-white dark:bg-[#2a3942] border border-slate-200 dark:border-transparent rounded-xl shadow-xl z-20 overflow-hidden animate-in fade-in zoom-in duration-150 origin-top-right p-1">
                          <div className="px-3 py-2 border-b border-slate-100 dark:border-[#202c33] mb-1">
                            <p className="text-[9px] font-bold text-slate-400 dark:text-[#8696a0] uppercase tracking-widest text-center">Export Format</p>
                          </div>
                          <button 
                            onClick={() => exportHistory('csv')}
                            className="w-full flex items-center gap-3 px-3 py-2.5 text-xs font-bold text-slate-600 dark:text-[#e9edef] hover:bg-slate-50 dark:hover:bg-[#202c33] rounded-lg transition-colors group"
                          >
                            <div className="w-8 h-8 rounded bg-slate-100 dark:bg-[#202c33] flex items-center justify-center group-hover:bg-slate-200 dark:group-hover:bg-[#182229] transition-colors">
                              <FileText className="w-4 h-4 text-blue-500" />
                            </div>
                            <span>CSV Document</span>
                          </button>
                          <button 
                            onClick={() => exportHistory('excel')}
                            className="w-full flex items-center gap-3 px-3 py-2.5 text-xs font-bold text-slate-600 dark:text-[#e9edef] hover:bg-slate-50 dark:hover:bg-[#202c33] rounded-lg transition-colors group"
                          >
                            <div className="w-8 h-8 rounded bg-slate-100 dark:bg-[#202c33] flex items-center justify-center group-hover:bg-slate-200 dark:group-hover:bg-[#182229] transition-colors">
                              <FileSpreadsheet className="w-4 h-4 text-emerald-500" />
                            </div>
                            <span>Excel Sheet</span>
                          </button>
                          <button 
                            onClick={() => exportHistory('pdf')}
                            className="w-full flex items-center gap-3 px-3 py-2.5 text-xs font-bold text-slate-600 dark:text-[#e9edef] hover:bg-slate-50 dark:hover:bg-[#202c33] rounded-lg transition-colors group"
                          >
                            <div className="w-8 h-8 rounded bg-slate-100 dark:bg-[#202c33] flex items-center justify-center group-hover:bg-slate-200 dark:group-hover:bg-[#182229] transition-colors">
                              <File className="w-4 h-4 text-red-500" />
                            </div>
                            <span>PDF Report</span>
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}
                {/* Mobile Close Button */}
                <Button 
                  variant="ghost" 
                  size="sm" 
                  className="md:hidden h-8 w-8 p-0 text-slate-400 hover:text-slate-600 dark:text-[#8696a0] dark:hover:text-white transition-colors"
                  onClick={() => setIsSidebarVisible(false)}
                  title="Close Sidebar"
                >
                  <X className="w-5 h-5" />
                </Button>
              </div>
            </header>
            <div className="flex-1 p-5 space-y-6 overflow-y-auto pr-3 custom-scrollbar transition-colors duration-300">
              {detailTarget.history.length > 0 ? (
                detailTarget.history.map((log: any, idx: number) => (
                  <div key={idx} className={`relative pl-6 border-l-2 pb-1 ${!log.endTime ? 'border-[#25d366] dark:border-[#00a884]' : 'border-slate-200 dark:border-[#2a3942]'}`}>
                    <div className={`absolute -left-[9px] top-0 w-4 h-4 rounded-full border-4 border-white dark:border-[#202c33] shadow-sm ${!log.endTime ? 'bg-[#25d366] dark:bg-[#00a884]' : 'bg-slate-200 dark:bg-[#2a3942]'}`}></div>
                    <div className="flex flex-col gap-1">
                      <div className="flex justify-between items-start">
                        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded uppercase bg-[#f0f2f5] dark:bg-[#182229] text-[#128c7e] dark:text-[#00a884]">
                          {log.command || 'LOG'} #{String(log.id).toUpperCase()}
                        </span>
                        {!log.endTime && (
                          <span className="text-[9px] font-bold px-1.5 py-0.5 rounded uppercase bg-[#dcf8c6] dark:bg-[#005c4b] text-[#075e54] dark:text-[#e9edef] animate-pulse">
                            ACTIVE
                          </span>
                        )}
                      </div>
                      <div className="mt-1 flex items-center justify-between">
                        <span className="text-xs font-bold text-slate-800 dark:text-[#e9edef]">{log.duration}</span>
                        <span className={`text-xs font-bold ${!log.endTime ? 'text-[#25d366] dark:text-[#00a884]' : 'text-slate-600 dark:text-[#8696a0]'}`}>
                          {log.duration}
                        </span>
                      </div>
                      <div className="flex flex-col gap-0.5 mt-1 border-t border-slate-100 dark:border-slate-700/50 pt-1.5">
                        <p className="text-[9px] text-slate-500 dark:text-slate-400"><span className="font-bold text-slate-400 dark:text-slate-500">START:</span> {log.startTime}</p>
                        <p className="text-[9px] text-slate-500 dark:text-slate-400"><span className="font-bold text-slate-400 dark:text-slate-500">END:</span> {log.endTime || 'Ongoing'}</p>
                      </div>
                    </div>
                  </div>
                ))
              ) : (
                <div className="text-center py-20 bg-slate-50 dark:bg-[#182229] border border-dashed border-slate-200 dark:border-[#2a3942] rounded-xl">
                  <Clock className="w-8 h-8 text-slate-200 dark:text-[#2a3942] mx-auto mb-3" />
                  <p className="text-xs font-bold text-slate-400 dark:text-[#8696a0] uppercase tracking-widest">No Records Found</p>
                </div>
              )}
            </div>
            </aside>
          </>
        )}
      </main>
      {/* Footer Section */}
      <footer className="bg-white dark:bg-[#202c33] border-t border-slate-200 dark:border-[#2a3942] py-4 px-6 text-center text-xs font-medium text-slate-500 dark:text-[#8696a0] transition-colors duration-300">
        © {new Date().getFullYear()} Enterprise Monitoring System. All rights reserved.
      </footer>
      {isSidebarVisible && (
        <style dangerouslySetInnerHTML={{ __html: `
          @media (max-width: 767px) {
            body { overflow: hidden; }
          }
        `}} />
      )}
      <style dangerouslySetInnerHTML={{ __html: `
        .custom-scrollbar::-webkit-scrollbar {
          width: 4px;
        }
        .custom-scrollbar::-webkit-scrollbar-track {
          background: transparent;
        }
        .custom-scrollbar::-webkit-scrollbar-thumb {
          background: #e2e8f0;
          border-radius: 10px;
        }
        .custom-scrollbar::-webkit-scrollbar-thumb:hover {
          background: #cbd5e1;
        }
      `}} />
    </div>
  );
}