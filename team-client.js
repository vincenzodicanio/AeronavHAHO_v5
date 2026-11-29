// ============================================================================
// AERONAV HAHO - Team Live Client (Sync GPS ogni 5s + Inviti URL)
// ============================================================================
const AeronavTeam = (() => {
  const STATE_KEY = "aeronav_haho_team_session_v1";
  const NICK_KEY = "aeronav_haho_team_nick_v1";
  let serverUrl = "";
  let session = null;
  let syncTimer = null;

  try {
    session = JSON.parse(localStorage.getItem(STATE_KEY));
  } catch (e) {}

  function saveSession(s) {
    session = s;
    try {
      if (s) {
        localStorage.setItem(STATE_KEY, JSON.stringify(s));
        if (s.nick) localStorage.setItem(NICK_KEY, s.nick);
      } else {
        localStorage.removeItem(STATE_KEY);
      }
    } catch (e) {}
  }

  function configure(opts) {
    if (opts && opts.server) serverUrl = String(opts.server).replace(/\/+$/, "");
  }

  function inGroup() {
    return !!(session && session.code && session.token && session.memberId);
  }

  function state() {
    return session || {};
  }

  function savedNickname() {
    try { return localStorage.getItem(NICK_KEY) || ""; } catch (e) { return ""; }
  }

  function fmtCode(code) {
    const c = String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    return c.length === 8 ? c.slice(0, 4) + "-" + c.slice(4) : c;
  }

  async function api(path, body = null) {
    if (!serverUrl) throw new Error("Indirizzo server non configurato");
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 6000);
    try {
      const res = await fetch(serverUrl + path, {
        method: body ? "POST" : "GET",
        headers: body ? { "Content-Type": "application/json" } : {},
        body: body ? JSON.stringify(body) : undefined,
        signal: ctl.signal
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err = new Error(data.error || `Errore server (${res.status})`);
        err.status = res.status;
        throw err;
      }
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  async function createGroup(nick, groupName) {
    const res = await api("/create", { nick, group_name: groupName });
    saveSession({
      code: res.code,
      groupName: res.group_name,
      memberId: res.member_id,
      token: res.token,
      nick
    });
    return session;
  }

  async function joinGroup(code, nick) {
    const res = await api("/join", { code, nick });
    saveSession({
      code: res.code,
      groupName: res.group_name,
      memberId: res.member_id,
      token: res.token,
      nick
    });
    return session;
  }

  async function groupInfo(code) {
    const clean = String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    return api("/group/" + clean);
  }

  function stop() {
    if (syncTimer) {
      clearInterval(syncTimer);
      syncTimer = null;
    }
  }

  function start({ getFix, onRoster, onMembers, onStatus, onLost }) {
    stop();
    if (!inGroup()) return;

    const tick = async () => {
      if (!inGroup()) return stop();
      try {
        const fix = typeof getFix === "function" ? getFix() : null;
        const res = await api("/sync", {
          code: session.code,
          member_id: session.memberId,
          token: session.token,
          fix
        });
        if (typeof onStatus === "function") onStatus({ online: true });
        const members = Array.isArray(res.members) ? res.members : [];
        if (typeof onRoster === "function") onRoster(members);
        if (typeof onMembers === "function") onMembers(members.filter(m => Number.isFinite(m.lat) && Number.isFinite(m.lon)));
      } catch (e) {
        if (e && e.status === 404) {
          stop();
          saveSession(null);
          if (typeof onLost === "function") onLost();
        } else if (typeof onStatus === "function") {
          onStatus({ online: false });
        }
      }
    };

    tick();
    syncTimer = setInterval(tick, 5000);
  }

  async function leave() {
    stop();
    if (inGroup() && serverUrl) {
      try {
        await api("/leave", { code: session.code, member_id: session.memberId, token: session.token });
      } catch (e) {}
    }
    saveSession(null);
  }

  function inviteLink() {
    if (!inGroup()) return "";
    const u = new URL(window.location.href.split("?")[0]);
    u.searchParams.set("team", session.code);
    if (serverUrl) u.searchParams.set("srv", serverUrl);
    return u.toString();
  }

  async function shareInvite() {
    const link = inviteLink();
    if (!link) return "failed";
    if (navigator.share) {
      try {
        await navigator.share({
          title: `AERONAV HAHO - Invito ${session.groupName || "Team"}`,
          text: `Unisciti al gruppo ${session.groupName || "Team"} (${fmtCode(session.code)})`,
          url: link
        });
        return "shared";
      } catch (e) {}
    }
    if (navigator.clipboard) {
      try {
        await navigator.clipboard.writeText(link);
        return "copied";
      } catch (e) {}
    }
    return "failed";
  }

  function pendingInvite() {
    return new URLSearchParams(window.location.search).get("team") || "";
  }

  function pendingInviteServer() {
    return new URLSearchParams(window.location.search).get("srv") || "";
  }

  function clearInviteFromUrl() {
    const u = new URL(window.location.href);
    if (u.searchParams.has("team") || u.searchParams.has("srv")) {
      u.searchParams.delete("team");
      u.searchParams.delete("srv");
      window.history.replaceState({}, "", u.toString());
    }
  }

  return {
    configure, inGroup, state, savedNickname, fmtCode,
    createGroup, joinGroup, groupInfo, start, stop, leave,
    inviteLink, shareInvite, pendingInvite, pendingInviteServer, clearInviteFromUrl
  };
})();
