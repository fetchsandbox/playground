"""Disposable lead-to-HubSpot workflow with an independent saved-state reader."""
import argparse
from contextlib import closing
from hmac import compare_digest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import re
import sqlite3
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, urlopen

CONTACTS = "/crm/v3/objects/contacts"
FIELDS = ("email", "firstname", "lastname", "company", "jobtitle")
KEY_PATTERN = re.compile(r"[a-z0-9-]{1,60}")


class Workflow:
    def __init__(self, database, crm_url, crm_token, verifier, run):
        base = urlsplit(crm_url)
        if (base.netloc != "fetchsandbox.com" or base.scheme != "https"
                or not re.fullmatch(r"/sandbox/[a-zA-Z0-9_-]+", base.path)
                or base.query or base.fragment):
            raise ValueError("Bind an isolated HTTPS FetchSandbox HubSpot twin")
        self.database = database
        self.crm_url = crm_url
        self.crm_token = crm_token
        self.verifier = verifier
        self.run = run
        with closing(sqlite3.connect(database)) as db, db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS attempts (
                    id TEXT PRIMARY KEY, classification TEXT NOT NULL,
                    stage TEXT NOT NULL, contact_id TEXT, provider_status INTEGER
                );
                CREATE TABLE IF NOT EXISTS outbox (
                    id TEXT PRIMARY KEY REFERENCES attempts(id), contact_id TEXT NOT NULL
                );
            """)

    def provider(self, route, payload=None):
        headers = {"Authorization": "Bearer " + self.crm_token,
                   "X-Flow-Run-Id": self.run, "Content-Type": "application/json",
                   "User-Agent": "fetchsandbox-crm-readback/1"}
        body = json.dumps(payload).encode() if payload is not None else None
        try:
            with urlopen(Request(self.crm_url + route, data=body, headers=headers), timeout=7) as response:
                return response.status, json.load(response)
        except HTTPError as error:
            return error.code, {}

    def accept(self, lead_id, lead):
        source = lead.get("source") if isinstance(lead, dict) else None
        if (not isinstance(lead, dict) or set(lead) != {*FIELDS, "source"}
                or source not in ("website", "legacy_import")
                or any(not isinstance(lead[f], str) or not lead[f].strip()
                       or len(lead[f]) > 120 for f in FIELDS)
                or not re.fullmatch(r"[a-z0-9._+-]+@example\.test", lead["email"])):
            return 400, {"status": "invalid_example_input"}
        classification = "sales" if source == "website" else "import"
        with closing(sqlite3.connect(self.database)) as db, db:
            inserted = db.execute(
                "INSERT OR IGNORE INTO attempts VALUES (?, ?, 'started', NULL, NULL)",
                (lead_id, classification)).rowcount
        if not inserted:
            return 409, {"status": "lead_id_already_seen"}
        expected = {key: lead[key] for key in FIELDS}
        mapped = dict(expected)
        if source == "legacy_import":
            # This workflow deliberately exercises a known outdated input mapping.
            mapped["job_title"] = mapped.pop("jobtitle")
        contact_id = None
        provider_status = None
        stage, status = "write_unconfirmed", 502
        try:
            provider_status, created = self.provider(CONTACTS, {"properties": mapped})
            if 400 <= provider_status < 500:
                stage, status = "crm_rejected", 422
            elif provider_status == 201:
                assigned = created.get("id") if isinstance(created, dict) else None
                if isinstance(assigned, str) and assigned.isdecimal():
                    contact_id = assigned
                    stage = "readback_unconfirmed"
                    read_status, saved = self.provider(
                        CONTACTS + "/" + contact_id + "?" + urlencode({"properties": ",".join(FIELDS)}))
                    if (read_status == 200 and saved.get("id") == contact_id
                            and all(saved.get("properties", {}).get(key) == value
                                    for key, value in expected.items())):
                        stage, status = "verified", 201
        except (URLError, TimeoutError, ValueError):
            # A timeout or malformed response can conceal a completed write.
            # Leave the entry held for reconciliation and never issue a blind retry.
            pass
        with closing(sqlite3.connect(self.database)) as db, db:
            db.execute("UPDATE attempts SET stage=?, contact_id=?, provider_status=? WHERE id=?",
                       (stage, contact_id, provider_status, lead_id))
            if stage == "verified":
                db.execute("INSERT INTO outbox VALUES (?, ?)", (lead_id, contact_id))
        return status, {"status": stage, "correlation_id": lead_id, "classification": classification,
                        "contact_id": contact_id, "provider_status": provider_status}

    def observe(self, lead_id):
        with closing(sqlite3.connect(self.database)) as db:
            db.row_factory = sqlite3.Row
            rows = db.execute("""
                SELECT attempts.*, (SELECT count(*) FROM outbox WHERE outbox.id=attempts.id) AS downstream_count
                FROM attempts WHERE id=?
            """, (lead_id,)).fetchall()
        return {"records": [dict(row) for row in rows]}


def adapter(workflow):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def reply(self, status, body):
            raw = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def scoped_key(self, route):
            if (self.headers.get("X-Flow-Run-Id") != workflow.run
                    or not compare_digest(self.headers.get("Authorization", ""), "Bearer " + workflow.verifier)):
                self.reply(401, {"error": "private rehearsal"})
                return
            prefix = "/" + route + "/"
            if not self.path.startswith(prefix) or not KEY_PATTERN.fullmatch(self.path[len(prefix):]):
                self.reply(404, {"error": "unknown route"})
                return
            return self.path[len(prefix):]

        def do_GET(self):
            if self.path == "/health":
                return self.reply(200, {"status": "listening"})
            lead = self.scoped_key("evidence")
            if lead:
                self.reply(200, workflow.observe(lead))

        def do_POST(self):
            lead = self.scoped_key("lead")
            if not lead:
                return
            try:
                size = int(self.headers.get("Content-Length", 0))
                if not 0 < size <= 4096:
                    raise ValueError("invalid input size")
                payload = json.loads(self.rfile.read(size))
            except (ValueError, UnicodeError):
                return self.reply(400, {"status": "invalid_example_input"})
            self.reply(*workflow.accept(lead, payload))
    return Handler


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--db", required=True)
    args = parser.parse_args()
    workflow = Workflow(args.db, os.environ["HUBSPOT_TWIN_URL"], os.environ["HUBSPOT_API_KEY"],
                        os.environ["FETCHSANDBOX_VERIFIER_TOKEN"], os.environ["FETCHSANDBOX_FLOW_RUN_ID"])
    with ThreadingHTTPServer(("127.0.0.1", args.port), adapter(workflow)) as server:
        server.serve_forever()


if __name__ == "__main__":
    main()
