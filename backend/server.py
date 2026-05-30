"""
HermesDash Backend — local voice-first chat + dashboard
FastAPI server bridging the frontend to Hermes agent (Cille)
"""

import asyncio
import json
import os
import subprocess
import time
from pathlib import Path
from datetime import datetime
from typing import Optional

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse
from pydantic import BaseModel

app = FastAPI(title="HermesDash")

# Paths
FRONTEND_DIR = Path(__file__).parent.parent / "frontend"
HERMES_HOME = Path.home() / ".hermes"
MESSAGES_FILE = HERMES_HOME / "dash_messages.jsonl"

# Ensure directories exist
HERMES_HOME.mkdir(exist_ok=True)


# ─── Models ────────────────────────────────────────────

class ChatMessage(BaseModel):
    text: str
    voice: bool = False  # Was this spoken input?
    timestamp: Optional[float] = None


class DashboardData(BaseModel):
    cpu_percent: float
    memory_percent: float
    disk_percent: float
    active_projects: list
    today_events: list
    agent_status: str


# ─── System Stats ──────────────────────────────────────

def get_system_stats() -> dict:
    """Collect system dashboard data."""
    import psutil
    cpu = psutil.cpu_percent(interval=0.5)
    mem = psutil.virtual_memory()
    disk = psutil.disk_usage(Path.home())

    return {
        "cpu_percent": cpu,
        "memory_percent": mem.percent,
        "memory_used_gb": round(mem.used / (1024**3), 1),
        "memory_total_gb": round(mem.total / (1024**3), 1),
        "disk_percent": disk.percent,
        "disk_free_gb": round(disk.free / (1024**3), 1),
        "uptime_hours": round((time.time() - psutil.boot_time()) / 3600, 1),
    }


def get_calendar_today() -> list:
    """Get today's calendar events via icalBuddy."""
    try:
        result = subprocess.run(
            ["/usr/local/bin/icalBuddy", "-npn", "-nc", "-iep", "title,datetime",
             "events", "today"],
            capture_output=True, text=True, timeout=5
        )
        if result.returncode == 0:
            events = []
            for line in result.stdout.strip().split("\n"):
                line = line.strip()
                if line and not line.startswith("•"):
                    events.append(line.lstrip("• "))
            return [e for e in events if e]
    except Exception:
        pass
    return []


def get_projects() -> list:
    """Get active projects from memories."""
    projects_file = HERMES_HOME / "memories" / "projects.md"
    if projects_file.exists():
        content = projects_file.read_text()
        projects = []
        for line in content.split("\n"):
            if line.startswith("## "):
                projects.append(line[3:].strip())
        return projects[:6]
    return []


# ─── TTS (Text-to-Speech) ──────────────────────────────

def speak(text: str, blocking: bool = False):
    """Speak text using macOS `say` command with Danish voice."""
    # Strip markdown for speech
    clean = text.replace("**", "").replace("*", "").replace("`", "")
    clean = clean.replace("#", "").replace("_", "").replace("~", "")
    clean = clean.replace("✌️", "").replace("🐦‍⬛", "Munin")

    # Truncate very long responses for speech
    if len(clean) > 1000:
        clean = clean[:997] + "..."

    cmd = ["say", "-v", "Sara", clean]
    if blocking:
        subprocess.run(cmd, timeout=30)
    else:
        subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


# ─── Hermes Agent Integration ──────────────────────────

def send_to_hermes(message: str) -> str:
    """
    Send a message to Cille (Hermes agent) and get response.
    Uses `hermes -z` with --resume for persistent chat context.
    """
    try:
        # Call hermes CLI with persistent session
        result = subprocess.run(
            ["hermes", "-z", message, "--resume", "hermesdash"],
            capture_output=True,
            text=True,
            timeout=120,
            cwd=Path.home(),
            env={**os.environ, "HOME": str(Path.home())},
        )

        if result.returncode == 0 and result.stdout.strip():
            return result.stdout.strip()
        elif result.stderr:
            return f"[Fejl: {result.stderr.strip()[:200]}]"
        else:
            return "[Ingen respons fra Cille — prøv igen]"

    except subprocess.TimeoutExpired:
        return "[Cille tænker stadig... prøv igen om lidt]"
    except FileNotFoundError:
        return "[Hermes CLI ikke fundet — tjek installation]"
    except Exception as e:
        return f"[Fejl: {str(e)[:100]}]"


# ─── WebSocket Manager ─────────────────────────────────

class ConnectionManager:
    def __init__(self):
        self.active: list[WebSocket] = []

    async def connect(self, ws: WebSocket):
        await ws.accept()
        self.active.append(ws)

    def disconnect(self, ws: WebSocket):
        if ws in self.active:
            self.active.remove(ws)

    async def broadcast(self, data: dict):
        for ws in self.active:
            try:
                await ws.send_json(data)
            except Exception:
                pass


manager = ConnectionManager()


# ─── HTTP Endpoints ────────────────────────────────────

@app.get("/api/dashboard")
async def dashboard():
    """Get dashboard data."""
    try:
        stats = get_system_stats()
    except ImportError:
        stats = {"cpu_percent": 0, "memory_percent": 0, "disk_percent": 0}

    return {
        **stats,
        "active_projects": get_projects(),
        "today_events": get_calendar_today(),
        "agent_status": "online" if manager.active else "idle",
        "timestamp": time.time(),
    }


@app.get("/api/history")
async def history(limit: int = 50):
    """Get recent chat history."""
    if not MESSAGES_FILE.exists():
        return {"messages": []}

    messages = []
    with open(MESSAGES_FILE) as f:
        for line in f:
            if line.strip():
                messages.append(json.loads(line))

    return {"messages": messages[-limit:]}


@app.post("/api/speak")
async def api_speak(data: ChatMessage):
    """Speak text via TTS."""
    if data.text:
        speak(data.text)
    return {"status": "ok"}


# ─── WebSocket ─────────────────────────────────────────

@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket):
    await manager.connect(ws)

    # Send welcome
    welcome = {
        "type": "system",
        "text": "Cille er klar ✌️",
        "timestamp": time.time(),
    }
    await ws.send_json(welcome)

    # Speak welcome
    speak("Hej Michael! Jeg er klar.", blocking=False)

    try:
        while True:
            data = await ws.receive_json()

            if data.get("type") == "message":
                user_msg = data.get("text", "")

                # Save user message
                msg_entry = {
                    "role": "user",
                    "text": user_msg,
                    "voice": data.get("voice", False),
                    "timestamp": time.time(),
                }
                with open(MESSAGES_FILE, "a") as f:
                    f.write(json.dumps(msg_entry, ensure_ascii=False) + "\n")

                # Send typing indicator
                await ws.send_json({"type": "typing", "text": "Cille tænker..."})

                # Get response from Hermes
                response = send_to_hermes(user_msg)

                # Save response
                resp_entry = {
                    "role": "cille",
                    "text": response,
                    "timestamp": time.time(),
                }
                with open(MESSAGES_FILE, "a") as f:
                    f.write(json.dumps(resp_entry, ensure_ascii=False) + "\n")

                # Send response
                await ws.send_json({
                    "type": "response",
                    "text": response,
                    "timestamp": time.time(),
                })

                # Speak response
                speak(response, blocking=False)

            elif data.get("type") == "ping":
                await ws.send_json({"type": "pong"})

    except WebSocketDisconnect:
        manager.disconnect(ws)


# ─── Static Files ──────────────────────────────────────

@app.get("/")
async def root():
    return FileResponse(FRONTEND_DIR / "index.html")


# Mount static files after routes
app.mount("/", StaticFiles(directory=str(FRONTEND_DIR)), name="static")


# ─── Main ──────────────────────────────────────────────

if __name__ == "__main__":
    import uvicorn
    speak("Cille starter op...", blocking=True)
    uvicorn.run(app, host="127.0.0.1", port=8765, log_level="info")
