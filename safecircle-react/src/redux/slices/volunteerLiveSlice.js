import { createSlice } from "@reduxjs/toolkit";
import { logout } from "./authSlice.js";

// This slice holds everything that used to live in VolunteerDashboard's
// useState. Redux state lives outside the React component tree, so
// navigating to another page (which unmounts VolunteerDashboard) no
// longer wipes it — it's still here exactly as you left it when you
// come back.
const initialState = {
  isOnline: false,
  onlinePreference: null,
  volunteerName: "",
  activityLog: [],
  liveAlerts: [],
  activeDistance: null,
  liveAI: null,
  alertSeverities: {},
  // Active mission info — needed to redraw the victim marker + route
  // on the map when the component remounts mid-mission.
  activeMission: null, // { victimSocketId, lat, lon }
};

const volunteerLiveSlice = createSlice({
  name: "volunteerLive",
  initialState,
  reducers: {
    setOnline(state, action) {
      state.isOnline = action.payload;
    },
    setOnlinePreference(state, action) {
      state.onlinePreference = action.payload;
    },
    setVolunteerName(state, action) {
      state.volunteerName = action.payload;
    },
    addActivityLog(state, action) {
      state.activityLog.unshift(action.payload);
    },
    addLiveAlert(state, action) {
      const incoming = action.payload;
      const index = state.liveAlerts.findIndex((alert) => alert.emergencyId === incoming.emergencyId);
      if (index < 0) state.liveAlerts.unshift(incoming);
      else state.liveAlerts[index] = incoming;
    },
    replaceLiveAlerts(state, action) {
      state.liveAlerts = action.payload;
      const visible = new Set(state.liveAlerts.map((alert) => alert.emergencyId));
      if (state.activeMission) visible.add(state.activeMission.emergencyId);
      for (const id of Object.keys(state.alertSeverities)) {
        if (!visible.has(id)) delete state.alertSeverities[id];
      }
      if (state.liveAI && !visible.has(state.liveAI.emergencyId)) state.liveAI = null;
    },
    removeLiveAlert(state, action) {
      state.liveAlerts = state.liveAlerts.filter((a) => a.id !== action.payload);
    },
    setActiveDistance(state, action) {
      state.activeDistance = action.payload;
    },
    setLiveAI(state, action) {
      state.liveAI = action.payload;
    },
    setAlertSeverity(state, action) {
      const { emergencyId, ...severity } = action.payload;
      if (emergencyId) state.alertSeverities[emergencyId] = severity;
    },
    setActiveMission(state, action) {
      state.activeMission = action.payload;
    },
    clearMission(state, action) {
      const emergencyId = action.payload;
      if (!emergencyId) return;
      state.liveAlerts = state.liveAlerts.filter((alert) => alert.emergencyId !== emergencyId);
      delete state.alertSeverities[emergencyId];
      if (state.liveAI?.emergencyId === emergencyId) state.liveAI = null;
      if (state.activeMission?.emergencyId === emergencyId) {
        state.activeDistance = null;
        state.activeMission = null;
      }
    },
  },
  extraReducers: (builder) => builder.addCase(logout, () => initialState),
});

export const {
  setOnline,
  setOnlinePreference,
  setVolunteerName,
  addActivityLog,
  addLiveAlert,
  replaceLiveAlerts,
  removeLiveAlert,
  setActiveDistance,
  setLiveAI,
  setAlertSeverity,
  setActiveMission,
  clearMission,
} = volunteerLiveSlice.actions;

export default volunteerLiveSlice.reducer;
