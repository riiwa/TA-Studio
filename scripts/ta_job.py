#!/usr/bin/env python3
"""Deterministic TensorArt job runner for TA Studio.

Usage: python3 ta_job.py quote|run <payload-url>

The payload JSON (tool name, positional inputs, confirmed quote, reference
files) is stored by the artifact as a blob; this script downloads it so the
agent never has to copy a long prompt through chat/tool text. It uploads
reference files, resolves {"__input": n, "shape": ...} placeholders,
sanitizes strings, calls the TensorArt connector helper with properly
encoded JSON, and prints ONE compact JSON line for the agent to save back
through the artifact actions.

Sanitization matters: the credential-egress template rejects request
bodies containing JSON escape sequences (\\n, \\t, \\", \\\\), so prompts
with line breaks, tabs, quotes or backslashes made every quote fail with
"failed to render template ... invalid character '\\n' in string literal"
(verified 2026-12-16). Strings are normalized before sending.
"""
import base64
import glob
import hashlib
import json
import mimetypes
import os
import re
import subprocess
import sys
import time
import urllib.request

HELPER = os.path.expanduser(
    "~/workspace/custom-connectors/custom.tensorart/bin/tensorart.py")
OUT_DIR = os.path.expanduser("~/workspace/your_files/tensorart-studio")


def clean(value):
    if isinstance(value, str):
        value = re.sub(r"[\r\n\t\f\v]+", " ", value)
        value = value.replace('"', "'").replace("\\", "/")
        value = "".join(c for c in value if ord(c) >= 32)
        return value
    if isinstance(value, list):
        return [clean(v) for v in value]
    if isinstance(value, dict):
        return {k: clean(v) for k, v in value.items()}
    return value


def helper(path, body):
    encoded = json.dumps(clean(body))
    json.loads(encoded)  # validate before sending; never send broken JSON
    if any(esc in encoded for esc in ("\\n", "\\r", "\\t", '\\"', "\\\\")):
        raise RuntimeError(
            "Payload still contains a character the TensorArt connection "
            "rejects (line break, tab, quote or backslash). Remove it and retry.")
    r = subprocess.run(
        ["python3", HELPER, path, encoded],
        capture_output=True, text=True, timeout=180)
    if r.returncode != 0:
        tail = (r.stderr or r.stdout).strip().splitlines()
        raise RuntimeError(tail[-1] if tail else f"{path} failed")
    return json.loads(r.stdout)


SPACE_DIR = os.path.expanduser("~/workspace/ts-spaces/tensorart-studio")


def fetch(url):
    # Artifact blob URLs are relative (./blobs/<base64 key>); the bytes live
    # in the local blob store as objects/<sha256(key)[:2]>/<sha256(key)>.
    m = re.search(r"(?:^|/)blobs/([A-Za-z0-9+/=_-]+)$", url)
    if m and not url.startswith("http"):
        key = base64.b64decode(m.group(1)).decode("utf-8")
        digest = hashlib.sha256(key.encode("utf-8")).hexdigest()
        stores = [os.path.join(SPACE_DIR, "blobs")] + sorted(glob.glob(
            os.path.join(SPACE_DIR, ".space-build", "data-workspaces", "*", "blobs")))
        for store in stores:
            path = os.path.join(store, "objects", digest[:2], digest)
            if os.path.exists(path):
                with open(path, "rb") as f:
                    return f.read(), mimetypes.guess_type(key)[0]
        raise RuntimeError(f"Stored file not found for blob key {key}")
    req = urllib.request.Request(url, headers={"User-Agent": "TA-Studio/1.0"})
    with urllib.request.urlopen(req, timeout=120) as resp:
        return resp.read(), resp.headers.get_content_type()


def upload_ref(ref):
    if ref.get("uploadedUrl"):
        return ref["uploadedUrl"]
    data, _ = fetch(ref["url"])
    up = helper("file/upload", {"filename": ref["filename"]})
    d = up.get("data") or {}
    put_url = (d.get("uploadUrl") or "").replace("http://", "https://", 1)
    if not put_url:
        raise RuntimeError(f"file/upload returned no uploadUrl: {up}")
    req = urllib.request.Request(
        put_url, data=data, method="PUT",
        headers={"Content-Type": ref.get("contentType") or "application/octet-stream"})
    with urllib.request.urlopen(req, timeout=300) as resp:
        resp.read()
    url = d.get("displayUrl") or d.get("accessUrl")
    if not url:
        raise RuntimeError(f"file/upload returned no displayUrl: {up}")
    return url


def resolve(value, refs, uploaded):
    if isinstance(value, dict):
        if "__input" in value:
            ref = refs[value["__input"]]
            if value.get("shape") == "object":
                return {"url": uploaded[ref["idx"]],
                        "mimeType": ref.get("contentType") or "image/png"}
            return uploaded[ref["idx"]]
        return {k: resolve(v, refs, uploaded) for k, v in value.items()}
    if isinstance(value, list):
        return [resolve(v, refs, uploaded) for v in value]
    return value


def output_urls(node, found):
    if isinstance(node, dict):
        for k, v in node.items():
            if k in ("url", "fileUrl", "displayUrl", "accessUrl", "value") \
                    and isinstance(v, str) and v.startswith("http"):
                found.append(v)
            else:
                output_urls(v, found)
    elif isinstance(node, list):
        for v in node:
            output_urls(v, found)
    return found


def main():
    mode, payload_url = sys.argv[1], sys.argv[2]
    raw, _ = fetch(payload_url)
    payload = json.loads(raw.decode("utf-8"))
    refs = {r["idx"]: r for r in payload.get("refs", [])}
    uploaded = {}
    newly = []
    for idx, ref in sorted(refs.items()):
        uploaded[idx] = upload_ref(ref)
        if not ref.get("uploadedUrl"):
            newly.append({"idx": idx, "url": uploaded[idx]})
    inputs = clean(resolve(payload["inputs"], refs, uploaded))
    tool = payload["toolName"]

    if mode == "quote":
        res = helper("task/quote", {"toolName": tool, "inputs": inputs})
        if str(res.get("code")) != "0":
            raise RuntimeError(res.get("message") or f"quote failed: {res}")
        d = res["data"]
        detail = d.get("imageDetail") or d.get("detail")
        print(json.dumps({
            "ok": True, "credits": d["credits"],
            "confirmation": d["confirmation"],
            "detailJson": json.dumps(detail) if detail else None,
            "uploaded": newly,
        }))
        return

    body = {"toolName": tool, "inputs": inputs}
    if payload.get("quoteConfirmation"):
        body["confirmedQuote"] = payload["quoteConfirmation"]
    res = helper("task", body)
    if str(res.get("code")) != "0":
        raise RuntimeError(res.get("message") or f"submit failed: {res}")
    data = res.get("data") or {}
    task_id = str(data.get("taskId")
                  or (data.get("task") or {}).get("id") or "")
    if not task_id:
        raise RuntimeError(f"submit returned no taskId: {res}")
    print(json.dumps({"submitted": True, "taskId": task_id,
                      "uploaded": newly}), file=sys.stderr)

    deadline = time.time() + 25 * 60
    while True:
        q = helper("task/query", {"taskIds": [task_id]})
        tasks = (q.get("data") or {}).get("tasks") or q.get("data") or []
        if isinstance(tasks, dict):
            tasks = [tasks]
        task = tasks[0] if tasks else {}
        status = str(task.get("status") or "")
        if status == "FINISH":
            break
        if status in ("EXCEPTION", "CANCELED"):
            raise RuntimeError(
                f"Task {status}: {task.get('error') or task.get('message') or task}")
        if time.time() > deadline:
            raise RuntimeError(f"Task {task_id} still {status or 'pending'} after 25 minutes")
        time.sleep(5)

    urls = []
    for out in task.get("outputs") or []:
        output_urls(out, urls)
    if not urls:
        output_urls(task, urls)
    # De-duplicate, keep order; drop thumbnail/snapshot variants when a
    # full file is also present.
    seen, uniq = set(), []
    for u in urls:
        if u not in seen:
            seen.add(u)
            uniq.append(u)
    full = [u for u in uniq if "snapshot" not in u and "thumbnail" not in u]
    if full:
        uniq = full
    if not uniq:
        raise RuntimeError(f"Task finished but no output URL found: {task}")

    job_id = payload.get("jobId")
    out_dir = os.path.join(OUT_DIR, f"job-{job_id}")
    os.makedirs(out_dir, exist_ok=True)
    files = []
    for n, url in enumerate(uniq, 1):
        data, ctype = fetch(url)
        ext = mimetypes.guess_extension(ctype or "") or ".png"
        if ext == ".jpe":
            ext = ".jpg"
        name = f"tensorart-{job_id}-{n}{ext}"
        path = os.path.join(out_dir, name)
        with open(path, "wb") as f:
            f.write(data)
        files.append({"filename": name,
                      "contentType": ctype or "image/png",
                      "path": path, "bytes": len(data)})
    print(json.dumps({"ok": True, "taskId": task_id, "files": files,
                      "uploaded": newly}))


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # noqa: BLE001 - report as one JSON line
        print(json.dumps({"ok": False, "error": str(e)[:1500]}))
        sys.exit(1)
