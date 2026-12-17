#!/usr/bin/env python3
"""Resolve a pasted Civitai link to its real image/video file for TA Studio.

Usage: python3 civitai_resolve.py <civitai-url> <output-file> [image|media]

Civitai page links (civitai.com / civitai.red /images/<id>, /models/<id>,
/posts/<id>, model versions) return HTML, not a file, and Civitai blocks
the default Python user agent — fetching them directly just fails. So the
link is resolved through the Civitai Site API instead: the saved
custom.civitai connector credential (Bearer key in the Secure Vault, host
civitai.com) plus a browser User-Agent, reading /api/v1 models /
model-versions / images metadata and downloading the real file URL from
the API response. civitai.red links carry the same IDs, so they resolve
against civitai.com too.

Prints ONE JSON line: {"ok": true, "kind", "contentType", "filename",
"resolvedUrl", "title", "width", "height", "sizeBytes"} with the bytes in
<output-file>, or {"ok": false, "error": "<plain reason>"}. On a 429 it
stops immediately — no retry — and says so.
"""
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")

BASE = "https://civitai.com/api/v1"
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/120.0 Safari/537.36")
MAX_IMAGE = 25 * 1024 * 1024
MAX_VIDEO = 50 * 1024 * 1024
PAGE_HOSTS = {"civitai.com", "www.civitai.com", "civitai.red", "www.civitai.red"}
CDN_HOSTS = {"image.civitai.com", "image.civitai.red"}


class ResolveError(Exception):
    pass


def fail(msg):
    print(json.dumps({"ok": False, "error": msg}))
    sys.exit(0)


def api_get(path, params=None):
    """Authenticated Civitai API GET via the saved connector credential."""
    from dynamic_credentials import add_surrogate_to_request, read_json_response

    url = BASE + path
    if params:
        url += "?" + urllib.parse.urlencode(
            {k: v for k, v in params.items() if v is not None})
    req = urllib.request.Request(url, headers={
        "User-Agent": UA, "Accept": "application/json"})
    add_surrogate_to_request(req, "custom.civitai", allowed_hosts=["civitai.com"])

    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *args):
            raise ResolveError("Civitai API redirected unexpectedly; "
                               "paste the image/model page link again.")

    try:
        with urllib.request.build_opener(NoRedirect()).open(req, timeout=30) as resp:
            return read_json_response(resp)
    except urllib.error.HTTPError as e:
        if e.code == 429:
            raise ResolveError(
                "Civitai rate-limited the API (429). Wait a bit, then paste "
                "the link again — or upload the file directly.")
        if e.code in (401, 403):
            raise ResolveError(
                f"Civitai API refused the request ({e.code}). The saved API "
                "key may lack access to this content (e.g. account content "
                "settings) — check the link, or upload the file directly.")
        if e.code == 404:
            raise ResolveError(
                "Civitai API could not find that item (404). Check the "
                "link is a public image/model/post, or upload directly.")
        raise ResolveError(
            f"Civitai API returned {e.code}. Check the link, or upload "
            "the file directly.")
    except ResolveError:
        raise
    except Exception as e:
        raise ResolveError(
            f"Could not reach the Civitai API ({e}). Check the link, or "
            "upload the file directly.")


def pick_media(items, want):
    """First usable image/video entry, preferring the wanted kind."""
    usable = [i for i in (items or []) if isinstance(i, dict) and i.get("url")]
    if not usable:
        return None
    if want == "image":
        for i in usable:
            if (i.get("type") or "image") == "image":
                return i
    return usable[0]


def full_res(url):
    # API image URLs often carry width=450; ask the CDN for the original.
    return re.sub(r"/width=\d+/", "/original=true/", url)


def resolve(url, want):
    """Return (file_url, title) for a Civitai link, via the API."""
    parsed = urllib.parse.urlparse(url)
    host = (parsed.hostname or "").lower()
    path = parsed.path or "/"
    query = urllib.parse.parse_qs(parsed.query)

    if host in CDN_HOSTS:
        # Direct CDN file: filename is usually the image id. Try the API
        # first (fresh original URL); the pasted file URL itself is the
        # fallback since it already is the real file.
        m = re.search(r"/(\d+)\.[a-z0-9]+$", path, re.I)
        if m:
            try:
                return resolve_image_id(m.group(1), want)
            except ResolveError as e:
                if "429" in str(e) or "rate-limited" in str(e):
                    raise
        return url, ""

    if host not in PAGE_HOSTS:
        raise ResolveError("That is not a Civitai link.")

    if re.match(r"^/api/download/", path):
        raise ResolveError(
            "That Civitai link downloads a model file, not an image. "
            "Paste the model page, image page, or post link instead.")

    m = re.match(r"^/images/(\d+)", path)
    if m:
        return resolve_image_id(m.group(1), want)

    m = re.match(r"^/posts/(\d+)", path)
    if m:
        data = api_get("/images", {"postId": m.group(1), "limit": 20,
                                   "nsfw": "X"})
        item = pick_media((data or {}).get("items"), want)
        if not item:
            raise ResolveError(
                "That Civitai post has no image/video the API can return. "
                "Paste the image page link, or upload the file directly.")
        return full_res(item["url"]), ""

    version_id = (query.get("modelVersionId") or [None])[0]
    m = re.match(r"^/model-versions/(\d+)", path)
    if m:
        version_id = m.group(1)
    m = re.match(r"^/models/(\d+)", path)
    if m:
        model = api_get(f"/models/{m.group(1)}") or {}
        versions = model.get("modelVersions") or []
        version = None
        if version_id:
            version = next((v for v in versions
                            if str(v.get("id")) == str(version_id)), None)
        if version is None and versions:
            version = versions[0]
        item = pick_media((version or {}).get("images"), want)
        if not item:
            raise ResolveError(
                "That Civitai model has no preview image/video the API "
                "can return. Paste an image page link, or upload directly.")
        return full_res(item["url"]), model.get("name") or ""
    if version_id:
        version = api_get(f"/model-versions/{version_id}") or {}
        item = pick_media(version.get("images"), want)
        if not item:
            raise ResolveError(
                "That Civitai model version has no preview image/video "
                "the API can return. Paste an image page link instead.")
        return full_res(item["url"]), version.get("name") or ""

    raise ResolveError(
        "That Civitai link is not an image, model, or post page. Paste a "
        "civitai.com/images/…, /models/…, or /posts/… link, or upload "
        "the file directly.")


def resolve_image_id(image_id, want):
    try:
        data = api_get(f"/images/{image_id}")
    except ResolveError as e:
        if "404" not in str(e):
            raise
        data = None
    if isinstance(data, dict):
        item = data if data.get("url") else pick_media(data.get("items"), want)
        if item and item.get("url"):
            return full_res(item["url"]), ""
    # No single-image API record: last resort, read the image page itself
    # (browser UA) and take the CDN file URL for this exact image id.
    page = f"https://civitai.com/images/{image_id}"
    req = urllib.request.Request(page, headers={"User-Agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            html = resp.read(4 * 1024 * 1024).decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        if e.code == 429:
            raise ResolveError(
                "Civitai rate-limited the request (429). Wait a bit, then "
                "paste the link again — or upload the file directly.")
        raise ResolveError(
            f"Civitai would not load that image page ({e.code}), and the "
            "API has no record for it. Upload the file directly instead.")
    except Exception:
        raise ResolveError(
            "Civitai would not load that image page, and the API has no "
            "record for it. Upload the file directly instead.")
    html = html.replace("\\u002F", "/").replace("\\/", "/")
    urls = re.findall(r"https://image\.civitai\.(?:com|red)/[^\s\"'<>]+", html)
    exact = [u for u in urls if re.search(rf"/{image_id}\.[a-z0-9]+", u, re.I)]
    chosen = exact[0] if exact else None
    if not chosen:
        raise ResolveError(
            "Could not find that image's file on Civitai. Paste the model "
            "or post link instead, or upload the file directly.")
    return full_res(chosen.split("?")[0]), ""


def sniff(b):
    if b[:4] == b"\x89PNG":
        return "image", "image/png", "png"
    if b[:3] == b"\xff\xd8\xff":
        return "image", "image/jpeg", "jpg"
    if b[:4] == b"RIFF" and b[8:12] == b"WEBP":
        return "image", "image/webp", "webp"
    if len(b) > 12 and b[4:8] == b"ftyp":
        brand = b[8:12].decode("ascii", "replace")
        if brand.startswith("qt"):
            return "video", "video/quicktime", "mov"
        return "video", "video/mp4", "mp4"
    if b[:4] == b"\x1a\x45\xdf\xa3":
        return "video", "video/webm", "webm"
    return None


def main():
    if len(sys.argv) < 3:
        fail("Internal error: missing Civitai URL or output path.")
    url, out_path = sys.argv[1], sys.argv[2]
    want = sys.argv[3] if len(sys.argv) > 3 else "media"
    try:
        file_url, title = resolve(url, want)
    except ResolveError as e:
        fail(str(e))

    req = urllib.request.Request(file_url, headers={"User-Agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            declared = int(resp.headers.get("Content-Length") or 0)
            if declared > MAX_VIDEO:
                fail("That Civitai file is over 50 MB — upload a smaller "
                     "file directly instead.")
            data = resp.read(MAX_VIDEO + 1)
    except urllib.error.HTTPError as e:
        if e.code == 429:
            fail("Civitai rate-limited the download (429). Wait a bit, "
                 "then paste the link again.")
        fail(f"Civitai would not serve that file ({e.code}). Upload it "
             "directly instead.")
    except Exception as e:
        fail(f"Could not download the Civitai file ({e}). Upload it "
             "directly instead.")

    kind = sniff(data)
    if not kind:
        fail("The Civitai file is not a PNG/JPEG/WEBP image or "
             "MP4/MOV/WEBM video. Upload the file directly instead.")
    media_kind, content_type, ext = kind
    if media_kind == "image" and len(data) > MAX_IMAGE:
        fail("That Civitai image is over 25 MB — upload a smaller file "
             "directly instead.")
    if len(data) > MAX_VIDEO:
        fail("That Civitai video is over 50 MB — upload a smaller file "
             "directly instead.")

    base = re.sub(r"[^\w.-]+", "-",
                  (title or "civitai").strip()).strip("-")[:60] or "civitai"
    filename = f"{base}.{ext}"
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    with open(out_path, "wb") as f:
        f.write(data)
    print(json.dumps({
        "ok": True, "kind": media_kind, "contentType": content_type,
        "filename": filename, "resolvedUrl": file_url, "title": title,
        "sizeBytes": len(data),
    }))


if __name__ == "__main__":
    main()
