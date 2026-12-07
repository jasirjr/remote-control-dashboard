import { Datalogger } from '../types';

export const initialDataloggers: Datalogger[] = [
  {
    id: "dl-01",
    name: "Main Workshop Hub",
    location: "Block A - Ground Floor",
    status: "online",
    lastSync: "Just now",
    controls: [
      {
        id: "c-1",
        control_number: 1,
        name: "Main Bay Lights",
        type: "light",
        isOn: true,
        hasSensing: true,
        isActualOn: true,
        lastQueued: 'ON',
        history: [
          { id: "h1", startTime: "Today, 08:00 AM", endTime: null, duration: "Active Now" },
          { id: "h2", startTime: "Yesterday, 06:00 PM", endTime: "Yesterday, 10:30 PM", duration: "4h 30m" },
        ]
      },
      {
        id: "c-2",
        control_number: 2,
        name: "Exhaust Fan 1",
        type: "fan",
        isOn: false,
        hasSensing: true,
        isActualOn: false,
        lastQueued: 'OFF',
        history: [
          { id: "h4", startTime: "Today, 10:15 AM", endTime: "Today, 11:45 AM", duration: "1h 30m" },
        ]
      },
      {
        id: "c-3",
        control_number: 3,
        name: "Auxiliary Pump",
        type: "pump",
        isOn: false,
        hasSensing: false,
        isActualOn: false,
        lastQueued: 'OFF',
        history: []
      }
    ]
  },
  {
    id: "dl-02",
    name: "Cooling Tower Sub-node",
    location: "Roof level",
    status: "online",
    lastSync: "2 mins ago",
    controls: [
      {
        id: "c-4",
        control_number: 1,
        name: "Cooling Tower Pump",
        type: "pump",
        isOn: true,
        hasSensing: true,
        isActualOn: true,
        lastQueued: 'ON',
        history: [
          { id: "h6", startTime: "Today, 06:00 AM", endTime: null, duration: "2h 23m" },
          { id: "h7", startTime: "Yesterday, 06:00 AM", endTime: "Yesterday, 07:10 AM", duration: "1h 10m" },
        ]
      }
    ]
  }
];