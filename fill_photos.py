"""Keeps the photo service's stored main photos current. Runs after update_listings.py in GitHub Actions.

1. Sends every listing's [ListingKey, photo version] to the photo service's /sync. It removes stored photos of listings
   that are no longer in the search and answers which listings don't have a current main photo stored yet.
2. Requests the main photo of each of those, which makes the photo service fetch it from Trestle and store it.
After the first run only new listings and listings whose photos changed get fetched.
Needs the repository secret PHOTO_SYNC_KEY (the same value as the SYNC_KEY secret on the photo Worker).
"""
import json, os, sys, time
from concurrent.futures import ThreadPoolExecutor
import requests

WORKER = "https://bscmls-photos.little-tree-b2c5.workers.dev"
HEAD = {"Referer": "https://search.bscmls.com/"}


def fetch(item):
    k, v = item
    for attempt in range(2):
        try:
            r = requests.get(f"{WORKER}/{k}/1?v={v}", headers=HEAD, timeout=60)
            if r.ok:
                return True
        except requests.RequestException:
            pass
        time.sleep(2)
    return False


def main():
    key = os.environ.get("PHOTO_SYNC_KEY")
    if not key:
        print("PHOTO_SYNC_KEY not set; skipping"); return
    items = [[x["k"], x.get("pv") or 0] for x in json.load(open("data/listings.json"))["items"] if x.get("pc")]
    r = requests.post(f"{WORKER}/sync", json={"items": items}, headers={"Authorization": f"Bearer {key}"}, timeout=120)
    r.raise_for_status()
    s = r.json()
    todo = s["missing"]
    print(f"{s['stored']} stored, {s['removed']} removed, {len(todo)} to fetch")
    t0, ok, done = time.time(), 0, 0
    with ThreadPoolExecutor(2) as pool:          # 2 at a time, so visitors' photos still get through
        for i in range(0, len(todo), 100):
            if time.time() - t0 > 40 * 60:     # leave room before the next hourly run; the rest go next time
                print("time limit; the rest go next run"); break
            ok += sum(pool.map(fetch, todo[i:i + 100]))
            done = min(i + 100, len(todo))
            print(f"  {done}/{len(todo)}")
    print(f"fetched {ok} of {done} tried")


if __name__ == "__main__":
    main()
