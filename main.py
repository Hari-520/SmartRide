from datetime import datetime, timedelta, timezone
from math import asin, cos, radians, sin, sqrt
import sqlite3
from uuid import uuid4

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

app = FastAPI(title="SmartRide API")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

ROUTE_STOPS = [
    ("Dwaraka Nagar", 13.1225, 77.6201),
    ("Bagalur Cross", 13.1277, 77.6194),
    ("Palanahalli Gate", 13.1145, 77.6115),
    ("Venkatala", 13.1128, 77.6062),
    ("Yelahanka Old Town", 13.1007, 77.5963),
    ("Aerodrome (Jakkur)", 13.0767, 77.5975),
    ("Byatarayanapura", 13.0622, 77.5921),
    ("Esteem Mall", 13.0475, 77.5919),
    ("Majestic", 12.9767, 77.5713),
]

STOPS = {name: (lat, lon) for name, lat, lon in ROUTE_STOPS}
STOP_INDEX = {name: i for i, (name, _, _) in enumerate(ROUTE_STOPS)}
MAX_STOP_PROXIMITY_KM = 2.5

DB_PATH = "smartride.db"
IST = timezone(timedelta(hours=5, minutes=30))


def get_db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db():
    with get_db() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS tickets (
                ticket_id TEXT PRIMARY KEY,
                source TEXT NOT NULL,
                destination TEXT NOT NULL,
                dest_lat REAL NOT NULL,
                dest_lon REAL NOT NULL,
                status TEXT NOT NULL,
                scanned_at TEXT
            )
            """
        )


init_db()


class IssueTicketRequest(BaseModel):
    source: str
    destination: str


class VerifyTicketRequest(BaseModel):
    ticket_id: str
    lat: float
    lon: float


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371.0
    dlat = radians(lat2 - lat1)
    dlon = radians(lon2 - lon1)
    a = sin(dlat / 2) ** 2 + cos(radians(lat1)) * cos(radians(lat2)) * sin(dlon / 2) ** 2
    return 2 * r * asin(sqrt(a))


def check_corridor(source: str, destination: str, lat: float, lon: float) -> tuple[bool, str]:
    src = source.strip()
    dst = destination.strip()
    if src not in STOP_INDEX or dst not in STOP_INDEX:
        return False, "Unknown route stops."

    start_idx = STOP_INDEX[src]
    end_idx = STOP_INDEX[dst]
    low_idx, high_idx = min(start_idx, end_idx), max(start_idx, end_idx)

    nearest_idx, nearest_name, nearest_dist = min(
        (
            (i, name, haversine_km(lat, lon, s_lat, s_lon))
            for i, (name, s_lat, s_lon) in enumerate(ROUTE_STOPS)
        ),
        key=lambda x: x[2],
    )

    if low_idx <= nearest_idx <= high_idx:
        return True, f"Valid within {src} -> {dst} (nearest: {nearest_name}, {nearest_dist:.2f} km)."

    if nearest_dist <= MAX_STOP_PROXIMITY_KM and (
        nearest_idx == low_idx - 1 or nearest_idx == high_idx + 1
    ):
        return True, f"Valid near corridor boundary ({nearest_name}, {nearest_dist:.2f} km)."

    return (
        False,
        f"Over-travel: GPS is near {nearest_name} ({nearest_dist:.2f} km), outside {src} -> {dst}.",
    )


@app.get("/stops")
def get_stops():
    return {
        "order": [name for name, _, _ in ROUTE_STOPS],
        "stops": {name: {"lat": lat, "lon": lon} for name, lat, lon in ROUTE_STOPS},
    }


@app.post("/tickets/issue")
def issue_ticket(req: IssueTicketRequest):
    src = req.source.strip()
    dst = req.destination.strip()
    if src not in STOPS or dst not in STOPS:
        return {"status": "RED", "reason": "UNKNOWN_STOP"}

    ticket_id = f"SR-{uuid4().hex[:8].upper()}"
    dest_lat, dest_lon = STOPS[dst]
    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO tickets (ticket_id, source, destination, dest_lat, dest_lon, status, scanned_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (ticket_id, src, dst, dest_lat, dest_lon, "UNUSED", None),
        )
    return {
        "ticket_id": ticket_id,
        "source": src,
        "destination": dst,
        "dest_lat": dest_lat,
        "dest_lon": dest_lon,
        "status": "UNUSED",
        "scanned_at": None,
    }


@app.post("/tickets/verify")
def verify_ticket(req: VerifyTicketRequest):
    tid = req.ticket_id.strip().upper()
    with get_db() as conn:
        row = conn.execute("SELECT * FROM tickets WHERE ticket_id = ?", (tid,)).fetchone()
        if not row:
            return {"status": "RED", "reason": "INVALID_TICKET", "message": "Ticket ID not found."}

        ticket = dict(row)
        if ticket["status"] == "USED":
            return {
                "status": "RED",
                "reason": "DUPLICATE_OR_REUSED",
                "message": f"Already scanned at {ticket['scanned_at']}.",
                "ticket": ticket,
            }

        in_corridor, corridor_msg = check_corridor(
            ticket["source"], ticket["destination"], req.lat, req.lon
        )
        if not in_corridor:
            return {
                "status": "RED",
                "reason": "OVER_TRAVEL",
                "message": corridor_msg,
                "ticket": ticket,
            }

        scanned_at = datetime.now(IST).strftime("%d %b %Y, %I:%M:%S %p IST")
        conn.execute(
            "UPDATE tickets SET status = ?, scanned_at = ? WHERE ticket_id = ?",
            ("USED", scanned_at, tid),
        )
        ticket["status"] = "USED"
        ticket["scanned_at"] = scanned_at

    return {
        "status": "GREEN",
        "reason": "VALID",
        "message": f"{corridor_msg} Marked USED.",
        "ticket": ticket,
    }


@app.post("/tickets/reset")
@app.post("/demo/reset")
def reset_demo_db():
    with get_db() as conn:
        conn.execute("DELETE FROM tickets")
    return {"status": "OK", "message": "All demo tickets cleared from smartride.db."}