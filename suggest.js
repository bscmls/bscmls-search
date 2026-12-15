/* Search-box suggestions shared by the start page (start.html) and the search page (index.html).
   An index looks like data/suggest.json: {cities, counties, zips, subs, listings}. */
(function () {
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const n = v => Number(v).toLocaleString("en-US");
  const plural = v => `${n(v)} listing${v === 1 ? "" : "s"}`;
  const ICON = {
    near: '<svg viewBox="0 0 24 24"><path d="M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zm9 3h-2.1A7 7 0 0 0 13 5.1V3h-2v2.1A7 7 0 0 0 5.1 11H3v2h2.1a7 7 0 0 0 5.9 5.9V21h2v-2.1a7 7 0 0 0 5.9-5.9H21v-2zm-9 6a5 5 0 1 1 0-10 5 5 0 0 1 0 10z"/></svg>',
    place: '<svg viewBox="0 0 24 24"><path d="M12 2a7 7 0 0 0-7 7c0 5 7 13 7 13s7-8 7-13a7 7 0 0 0-7-7zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5z"/></svg>',
    home: '<svg viewBox="0 0 24 24"><path d="M12 3 2 12h3v8h5v-5h4v5h5v-8h3L12 3z"/></svg>',
    tag: '<svg viewBox="0 0 24 24"><path d="M21 12 12 3H4v8l9 9 8-8zM7.5 9A1.5 1.5 0 1 1 9 7.5 1.5 1.5 0 0 1 7.5 9z"/></svg>'
  };

  /* Turn what the visitor picked into the search page's address (query string). */
  function toQuery(it) {
    const p = new URLSearchParams();
    if (it.kind === "near") p.set("near", "1");
    else if (it.kind === "city") { p.set("city", it.city); if (it.county) p.set("county", it.county); }
    else if (it.kind === "county") p.set("county", it.county);
    else if (it.kind === "zip") p.set("zip", it.zip);
    else if (it.kind === "sub") { p.set("q", it.name); if (it.city) p.set("city", it.city); }
    else if (it.kind === "listing") return "?mls=" + encodeURIComponent(it.mls) + "#/listing/" + encodeURIComponent(it.mls);
    else if (it.kind === "text") p.set("q", it.text);
    return "?" + p.toString();
  }

  function find(idx, raw) {
    const q = raw.trim().toLowerCase();
    if (!q) return [{ kind: "near", label: "Current location", sub: "Homes near you" }];
    const starts = s => s.toLowerCase().startsWith(q), has = s => s.toLowerCase().includes(q);
    const pick = (arr, test, max) => arr.filter(test).slice(0, max);
    const out = [];
    const digits = /^\d+$/.test(q);
    if (!digits) {
      const cities = [...pick(idx.cities, r => starts(r[0]), 5), ...pick(idx.cities, r => !starts(r[0]) && has(r[0]), 3)].slice(0, 5);
      cities.forEach(r => out.push({ kind: "city", city: r[0], county: r[1], label: `${r[0]}, MT`, sub: `${r[1]} County · ${plural(r[2])}`, icon: "place" }));
      pick(idx.counties, r => starts(r[0]) || has(r[0] + " county"), 3)
        .forEach(r => out.push({ kind: "county", county: r[0], label: `${r[0]} County, MT`, sub: plural(r[1]), icon: "place" }));
      pick(idx.subs, r => has(r[0]), 4)
        .forEach(r => out.push({ kind: "sub", name: r[0], city: r[1], label: r[0], sub: `Neighborhood · ${r[1]} · ${plural(r[2])}`, icon: "place" }));
      if (q.length >= 3) pick(idx.listings, r => r[2] && has(r[2]), 5)
        .forEach(r => out.push({ kind: "listing", key: r[0], mls: r[1], label: r[2], sub: `${r[3]}, MT · MLS #${r[1]}`, icon: "home" }));
    } else {
      pick(idx.zips, r => r[0].startsWith(q), 4)
        .forEach(r => out.push({ kind: "zip", zip: r[0], label: `${r[0]}`, sub: ["ZIP code", r[1], plural(r[2])].filter(Boolean).join(" · "), icon: "place" }));
      if (q.length >= 3) pick(idx.listings, r => String(r[1]).startsWith(q), 5)
        .forEach(r => out.push({ kind: "listing", key: r[0], mls: r[1], label: `MLS #${r[1]}`, sub: r[2] ? `${r[2]}, ${r[3]}` : `${r[3]}, MT · address withheld by seller`, icon: "tag" }));
      if (q.length >= 3) pick(idx.listings, r => r[2] && r[2].startsWith(q), 3)
        .forEach(r => out.push({ kind: "listing", key: r[0], mls: r[1], label: r[2], sub: `${r[3]}, MT · MLS #${r[1]}`, icon: "home" }));
    }
    return out.slice(0, 10);
  }

  /* Attach a suggestion list to an input. onPick(item) runs when a suggestion is chosen,
     or with {kind:"text", text} when Enter is pressed on plain text. */
  function attach(input, getIndex, onPick) {
    const box = document.createElement("div");
    box.className = "sg"; box.setAttribute("role", "listbox"); box.hidden = true;
    input.parentNode.appendChild(box);
    input.setAttribute("autocomplete", "off");
    input.setAttribute("aria-autocomplete", "list");
    let items = [], cur = -1;
    const render = () => {
      const idx = getIndex();
      if (!idx) { box.hidden = true; return; }
      items = find(idx, input.value); cur = -1;
      if (!items.length) { box.hidden = true; return; }
      box.innerHTML = items.map((it, i) => `<div class="sgi" role="option" data-i="${i}"><span class="sgic">${ICON[it.kind === "near" ? "near" : it.icon || "place"]}</span><span><b>${esc(it.label)}</b><small>${esc(it.sub || "")}</small></span></div>`).join("");
      box.hidden = false;
    };
    const move = d => {
      if (box.hidden) return;
      cur = (cur + d + items.length) % items.length;
      box.querySelectorAll(".sgi").forEach((e, i) => e.classList.toggle("on", i === cur));
    };
    const choose = i => { box.hidden = true; onPick(items[i]); };
    input.addEventListener("input", render);
    input.addEventListener("focus", render);
    input.addEventListener("keydown", e => {
      if (e.key === "ArrowDown") { e.preventDefault(); move(1); }
      else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
      else if (e.key === "Escape") box.hidden = true;
      else if (e.key === "Enter") {
        e.preventDefault();
        if (cur >= 0) choose(cur);
        else if (items.length && input.value.trim() && items[0].kind !== "near") choose(0);
        else if (input.value.trim()) { box.hidden = true; onPick({ kind: "text", text: input.value.trim() }); }
      }
    });
    box.addEventListener("mousedown", e => { const el = e.target.closest(".sgi"); if (el) { e.preventDefault(); choose(+el.dataset.i); } });
    document.addEventListener("click", e => { if (e.target !== input && !box.contains(e.target)) box.hidden = true; });
    return { close: () => { box.hidden = true; } };
  }

  /* Build an index from the full listing list (used on the search page, which already has it). */
  function indexFrom(items) {
    const count = f => { const m = new Map(); items.forEach(i => { const k = f(i); if (k) m.set(k, (m.get(k) || 0) + 1); }); return [...m].sort((a, b) => b[1] - a[1]); };
    const bad = /^(other|none|n\/a|na|unknown)$/i;
    return {
      cities: count(i => i.c && i.c + "|" + (i.co || "")).map(([k, v]) => [...k.split("|"), v]),
      counties: count(i => i.co).map(([k, v]) => [k, v]),
      zips: count(i => i.z && String(i.z).slice(0, 5)).map(([k, v]) => [k, "", v]),   // one entry per 5-digit ZIP, across all cities
      subs: count(i => i.sd && !bad.test(i.sd.trim()) && i.sd + "|" + i.c).map(([k, v]) => [...k.split("|"), v]),
      listings: items.map(i => [i.k, i.mls, i.a || "", i.c])
    };
  }

  window.BSCSuggest = { attach, toQuery, indexFrom };
})();
