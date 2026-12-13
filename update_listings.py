"""Builds the data for the public BSCMLS property search (search.html).

Runs in GitHub Actions every 6 hours. Trestle credentials come from repository secrets only.
Writes:
  data/listings.json            one small summary row per listing (search, cards, map)
  data/details/<ListingKey>.json remarks and features for the listing detail page
Photos are not stored here; the photo service (Cloudflare Worker) serves them.

IDX display rules applied here:
  * BSCMLS listings only (OriginatingSystemSubName SWMT_BSC), Active or Active Under Contract
  * No sold, expired, withdrawn or cancelled listings
  * IDX Include: a listing is included only when InternetEntireListingDisplayYN is explicitly Yes
  * IDX Display Address: the address (and the map pin) is included only when InternetAddressDisplayYN
    is explicitly Yes
  * Every listing carries the listing agent and listing brokerage names for attribution, plus (agent first)
    the agent's photo when the agent has one in the MLS, the office phone, and the office website when the
    office profile has one. Agent phone numbers, emails and websites are deliberately left out (scraping/spam).
"""
import json, os, re, glob, time, datetime as dt
from zoneinfo import ZoneInfo
import requests

BASE = "https://api.cotality.com/trestle"
TZ = ZoneInfo("America/Denver")
OUT = "data"

SUMMARY = ("ListingKey,ListingId,UnparsedAddress,City,PostalCode,ListPrice,BedroomsTotal,BathroomsTotalInteger,"
           "LivingArea,LotSizeAcres,PropertyType,PropertySubType,StandardStatus,DaysOnMarket,Latitude,Longitude,"
           "ListAgentFullName,ListAgentKey,ListOfficeKey,ListOfficeName,ListOfficePhone,PhotosCount,SubdivisionName,InternetEntireListingDisplayYN,"
           "InternetAddressDisplayYN")
DETAIL = ("PublicRemarks,YearBuilt,GarageSpaces,AssociationFee,AssociationFeeFrequency,TaxAnnualAmount,CountyOrParish,"
          "Heating,Cooling,Appliances,InteriorFeatures,ExteriorFeatures,Flooring,View,WaterSource,Sewer,LotFeatures,"
          "Basement,ParkingFeatures,Roof,ConstructionMaterials")
FEATURES = [("Heating", "Heating"), ("Cooling", "Cooling"), ("Appliances", "Appliances"),
            ("Interior", "InteriorFeatures"), ("Exterior", "ExteriorFeatures"), ("Flooring", "Flooring"),
            ("Basement", "Basement"), ("Lot", "LotFeatures"), ("Parking", "ParkingFeatures"), ("Roof", "Roof"),
            ("Construction", "ConstructionMaterials"), ("View", "View"), ("Water", "WaterSource"), ("Sewer", "Sewer")]


def token():
    r = requests.post(f"{BASE}/oidc/connect/token", data={
        "client_id": os.environ["TRESTLE_CLIENT_ID"],
        "client_secret": os.environ["TRESTLE_CLIENT_SECRET"],
        "grant_type": "client_credentials", "scope": "api"}, timeout=60)
    r.raise_for_status()
    return r.json()["access_token"]


def fetch_all(tok, entity, params):
    url, rows = f"{BASE}/odata/{entity}", []
    while url:
        for attempt in range(8):      # Trestle limits request rates; wait and retry when told to slow down
            r = requests.get(url, params=params, headers={"Authorization": f"Bearer {tok}"}, timeout=120)
            if r.status_code != 429:
                break
            wait = r.headers.get("Retry-After")
            time.sleep(min(120, int(wait) if wait and wait.isdigit() else 15 * (attempt + 1)))
        r.raise_for_status()
        j = r.json()
        rows += j.get("value", [])
        url, params = j.get("@odata.nextLink"), None
    return rows


def phone(s):
    d = re.sub(r"\D", "", s or "")[-10:]
    return f"({d[:3]}) {d[3:6]}-{d[6:]}" if len(d) == 10 else (s or "")


def office_sites(tok, keys):
    """Website from each listing office's MLS profile (many are blank)."""
    keys, urls = sorted(keys), {}
    for i in range(0, len(keys), 40):
        flt = " or ".join(f"OfficeKey eq '{k}'" for k in keys[i:i + 40])
        for o in fetch_all(tok, "Office", {"$filter": flt, "$select": "OfficeKey,OfficeUrl", "$top": 100}):
            u = (o.get("OfficeUrl") or "").strip()
            if u and not u.lower().startswith(("http://", "https://")):
                u = "https://" + u
            if u:
                urls[o["OfficeKey"]] = u
    return urls


def agent_photos(tok):
    """Agents who have a headshot in the MLS."""
    return {m["ResourceRecordKey"] for m in fetch_all(tok, "Media", {
        "$filter": "ResourceName eq 'Member' and MediaCategory eq 'AgentPhoto'",
        "$select": "MediaKey,ResourceRecordKey", "$orderby": "MediaKey", "$top": 1000})}


def fix_time(s):
    """Agents sometimes enter 12:00 or 1:30 as AM when they mean PM. No public open house starts
    between midnight and 7 am, so treat those hours as PM."""
    t = dt.datetime.fromisoformat(s.replace("Z", "+00:00")).astimezone(TZ).replace(second=0, microsecond=0)
    return t + dt.timedelta(hours=12) if t.hour < 7 else t


def open_houses(tok, now):
    rows = fetch_all(tok, "OpenHouse", {
        "$filter": f"OpenHouseDate ge {now.date().isoformat()} and OpenHouseStatus eq 'Active'"
                   " and OpenHouseType eq 'Public' and OriginatingSystemSubName eq 'SWMT_BSC'",
        "$select": "OpenHouseKey,ListingKey,OpenHouseStartTime,OpenHouseEndTime",
        "$orderby": "OpenHouseKey", "$top": 1000})
    out = {}
    for o in rows:
        if not o.get("OpenHouseStartTime") or not o.get("OpenHouseEndTime"):
            continue
        s, e = fix_time(o["OpenHouseStartTime"]), fix_time(o["OpenHouseEndTime"])
        if e <= s:
            e = s + dt.timedelta(hours=2)
        if e > now:
            out.setdefault(o["ListingKey"], []).append({"start": s.strftime("%Y-%m-%dT%H:%M"), "end": e.strftime("%Y-%m-%dT%H:%M")})
    return out


def main():
    tok = token()
    now = dt.datetime.now(TZ)
    props = fetch_all(tok, "Property", {
        "$filter": "(StandardStatus eq 'Active' or StandardStatus eq 'ActiveUnderContract')"
                   " and OriginatingSystemSubName eq 'SWMT_BSC' and InternetEntireListingDisplayYN eq true",
        "$select": SUMMARY + "," + DETAIL, "$orderby": "ListingKey", "$top": 1000})
    oh = open_houses(tok, now)
    sites = office_sites(tok, {p["ListOfficeKey"] for p in props if p.get("ListOfficeKey")})
    photos = agent_photos(tok)

    os.makedirs(f"{OUT}/details", exist_ok=True)
    items, keep = [], set()
    for p in props:
        if p.get("InternetEntireListingDisplayYN") is not True or not p.get("ListPrice"):
            continue                                  # double-check IDX Include on every row
        k = p["ListingKey"]
        show_addr = p.get("InternetAddressDisplayYN") is True
        la, lo = p.get("Latitude"), p.get("Longitude")
        if not (la and lo and 44.3 <= la <= 49.1 and -116.1 <= lo <= -104):
            la = lo = None                            # missing or mis-pinned (outside Montana): no map pin
        items.append({
            "k": k, "mls": p.get("ListingId"),
            "a": p.get("UnparsedAddress") if show_addr else None,
            "c": p.get("City") or "", "z": p.get("PostalCode") or "",
            "p": p["ListPrice"], "bd": p.get("BedroomsTotal"), "ba": p.get("BathroomsTotalInteger"),
            "sf": p.get("LivingArea"), "ac": p.get("LotSizeAcres"),
            "t": p.get("PropertyType") or "", "st": p.get("PropertySubType") or "",
            "s": p.get("StandardStatus"), "dom": p.get("DaysOnMarket") or 0,
            "la": la if show_addr else None, "lo": lo if show_addr else None,
            "ag": p.get("ListAgentFullName") or "", "of": p.get("ListOfficeName") or "",
            "ak": p.get("ListAgentKey") or "", "ap": 1 if p.get("ListAgentKey") in photos else 0,
            "op": phone(p.get("ListOfficePhone")), "ou": sites.get(p.get("ListOfficeKey"), ""),
            "pc": p.get("PhotosCount") or 0, "sd": p.get("SubdivisionName") or "",
            "oh": sorted(oh.get(k, []), key=lambda o: o["start"]),
        })
        fee = p.get("AssociationFee")
        detail = {
            "k": k, "r": p.get("PublicRemarks") or "", "yb": p.get("YearBuilt"),
            "garage": p.get("GarageSpaces"), "tax": p.get("TaxAnnualAmount"),
            "hoa": [fee, p.get("AssociationFeeFrequency") or "Monthly"] if fee else None,
            "county": p.get("CountyOrParish") or "",
            "subd": p.get("SubdivisionName") or "",
            "f": {label: p[field] for label, field in FEATURES if p.get(field)},
        }
        with open(f"{OUT}/details/{k}.json", "w") as f:
            json.dump(detail, f, separators=(",", ":"))
        keep.add(k)

    for path in glob.glob(f"{OUT}/details/*.json"):   # remove listings that are no longer active or allowed
        if os.path.basename(path)[:-5] not in keep:
            os.remove(path)
    with open(f"{OUT}/listings.json", "w") as f:
        json.dump({"updated": now.isoformat(timespec="minutes"), "items": items}, f, separators=(",", ":"))
    print(f"{len(items)} listings, {sum(1 for i in items if i['oh'])} with open houses")


if __name__ == "__main__":
    main()
