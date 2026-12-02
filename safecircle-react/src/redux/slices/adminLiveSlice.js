import { createSlice } from "@reduxjs/toolkit";
import { logout } from "./authSlice.js";
import { mergeSeverity } from "../../severity.js";

// Same idea as volunteerLiveSlice — keeps AdminDashboard's live socket
// data outside the component so it survives you clicking to another
// page and back, instead of resetting to empty every time.
const initialState = {
  alerts: [],
  onlineVolunteers: [],
  liveAI: null,
  alertSeverities: {},
};

const adminLiveSlice = createSlice({
  name: "adminLive",
  initialState,
  reducers: {
    addAlert(state, action) {
      const incident = action.payload;
      if (incident.severity) state.alertSeverities[incident.emergencyId] =
        mergeSeverity(state.alertSeverities[incident.emergencyId], incident);
      const index = state.alerts.findIndex((alert) => alert.emergencyId === incident.emergencyId);
      if (index < 0) state.alerts.unshift(incident);
      else state.alerts[index] = { ...incident, notified: Math.max(state.alerts[index].notified, incident.notified) };
    },
    setAdminSnapshot(state, action) {
      state.alerts = action.payload.incidents;
      state.onlineVolunteers = action.payload.volunteers;
      for (const incident of state.alerts) {
        if (incident.severity) state.alertSeverities[incident.emergencyId] =
          mergeSeverity(state.alertSeverities[incident.emergencyId], incident);
      }
      const activeIds = new Set(state.alerts.map((alert) => alert.emergencyId));
      for (const id of Object.keys(state.alertSeverities)) {
        if (!activeIds.has(id)) delete state.alertSeverities[id];
      }
      if (state.liveAI && !activeIds.has(state.liveAI.emergencyId)) state.liveAI = null;
    },
    addOnlineVolunteer(state, action) {
      const index = state.onlineVolunteers.findIndex((v) => v.socketId === action.payload.socketId);
      if (index < 0) state.onlineVolunteers.push(action.payload);
      else state.onlineVolunteers[index] = action.payload;
    },
    removeOnlineVolunteer(state, action) {
      state.onlineVolunteers = state.onlineVolunteers.filter((v) => v.socketId !== action.payload);
    },
    setLiveAI(state, action) {
      const severity = action.payload;
      state.liveAI = mergeSeverity(state.alertSeverities[severity.emergencyId], severity);
    },
    setAlertSeverity(state, action) {
      const severity = action.payload;
      if (severity.emergencyId) state.alertSeverities[severity.emergencyId] =
        mergeSeverity(state.alertSeverities[severity.emergencyId], severity);
    },
    clearIncident(state, action) {
      const emergencyId = action.payload;
      state.alerts = state.alerts.filter((alert) => alert.emergencyId !== emergencyId);
      delete state.alertSeverities[emergencyId];
      if (state.liveAI?.emergencyId === emergencyId) state.liveAI = null;
    },
  },
  extraReducers: (builder) => builder.addCase(logout, () => initialState),
});

export const {
  addAlert,
  setAdminSnapshot,
  addOnlineVolunteer,
  removeOnlineVolunteer,
  setLiveAI,
  setAlertSeverity,
  clearIncident,
} = adminLiveSlice.actions;

export default adminLiveSlice.reducer;
