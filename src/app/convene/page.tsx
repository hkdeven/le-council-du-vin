"use client";

import { useState, useEffect, useMemo, useRef } from "react";
import Link from "next/link";
import { seedMembers, DEFAULT_RULES, DEFAULT_THREAT } from "@/lib/seed";
import { loadMembers, rosterOrder } from "@/lib/members";
import { swr, writeSwr } from "@/lib/swr";
import { sendEmail } from "@/lib/sendEmail";
import { shrink } from "@/lib/photoShrink";
import { priceCaveat } from "@/lib/labelRead";
import { TwinPopup, MetBeforeNotice, OverwriteConfirm } from "@/components/WineWarning";
import type { MetBefore } from "@/lib/wineMatch";
import { fetchGatherings, createGathering, updateGathering, deleteGathering, setRsvp, rsvpOf, pickUpcoming, gatheringsLive, type RsvpAnswer, type RsvpLists, DEFAULT_GATHER_TIME } from "@/lib/gatherings";
import { useRiteOpen } from "@/lib/useRiteOpen";
import { supabase } from "@/lib/supabase";
import { toRoman } from "@/lib/util";
import { useAuth } from "@/components/AuthProvider";
import MoonDivider from "@/components/MoonDivider";
import { useWineCount } from "@/lib/useWineCount";
import { fetchOffering, saveOffering, sealedOfferingMembers, type Offering as OfferingData } from "@/lib/bottles";
import { prophecyRecord } from "@/lib/prophecy";
import { fetchAnnals } from "@/lib/annals";
import GrapePicker from "@/components/GrapePicker";
import { detectVarietals } from "@/lib/varietals";
import { shareToWhatsApp } from "@/lib/share";
import Avatar from "@/components/Avatar";
import MemberCard from "@/components/MemberCard";
import type { Gathering, Member } from "@/lib/types";

const fmtDate = (d: string) =>
  new Date(d).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "long" });

const initialsOf = (name: string) => name.split(" ").map((w) => w[0]).join("").slice(0, 2).toUpperCase();

// Each member's private bottle registration for a gathering. Nobody else —
// not even the Keiser — can see it until the cloths are lifted. Once sealed,
// the wine's name is hidden from the screen too; the member can edit or erase.
function Offering({ gatheringId, meId }: { gatheringId: string; meId: string }) {
  const { sleeping: sealDisabled } = useAuth();
  const [title, setTitle] = useState("");
  const [price, setPrice] = useState("");
  const [varietals, setVarietals] = useState<string[]>([]);
  const [sealed, setSealed] = useState(false);
  const [editing, setEditing] = useState(false);

  // The same camera the summons' page carries, for members who log their wine
  // in the app instead. The route reads the label and looks the wine up; every
  // field it fills stays the member's to change before they seal.
  const labelRef = useRef<HTMLInputElement>(null);
  const [scanning, setScanning] = useState(false);
  const [scanCaveat, setScanCaveat] = useState("");
  // The same two warnings the letter's page shows: a twin already logged for
  // tonight (naming nobody), and a wine the Council has met before. Neither
  // forbids the bottle.
  const [twin, setTwin] = useState("");
  const [metBefore, setMetBefore] = useState<MetBefore | null>(null);
  const checkWine = async (name: string) => {
    if (!gatheringsLive() || name.trim().length < 4) { setTwin(""); setMetBefore(null); return; }
    try {
      const token = (await supabase?.auth.getSession())?.data.session?.access_token;
      const r = await fetch("/api/offering/check", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ title: name, gatheringId }),
      });
      const b = await r.json();
      if (!b?.ok) return;
      setTwin(b.tonightWords || "");
      setMetBefore(b.before || null);
    } catch { /* a warning that cannot be fetched is simply not shown */ }
  };
  const [canScan, setCanScan] = useState(false);
  useEffect(() => {
    // Only offer it where it can work: a demo browser has no post office, and
    // the key may not be set.
    if (!gatheringsLive()) return;
    fetch("/api/offering/label").then((r) => r.json()).then((b) => setCanScan(!!b?.available)).catch(() => {});
  }, []);
  const scanLabel = async (file: File) => {
    if (scanning || sealDisabled) return;
    setScanning(true); setScanCaveat("");
    try {
      const { data, mediaType } = await shrink(file);
      const token = (await supabase?.auth.getSession())?.data.session?.access_token;
      const r = await fetch("/api/offering/label", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ image: data, mediaType }),
      });
      const b = await r.json();
      if (!r.ok || !b.ok) { alert(b.error || b.skipped || "The label could not be read."); return; }
      const got = b.reading as { title: string; grape: string; price: number | null; priceNote: string; confident: boolean };
      if (got.title) setTitle(got.title);
      if (got.grape) setVarietals([...new Set(got.grape.split(",").map((x: string) => x.trim()).filter(Boolean))]);
      if (got.price != null) { setPrice(String(got.price)); setScanCaveat(priceCaveat(got.priceNote)); }
      if (!got.confident) setScanCaveat("The label was hard to make out. Check every line before sealing.");
      if (got.title) checkWine(got.title);
    } catch {
      alert("That photograph could not be opened. Try another, or type the wine in.");
    } finally {
      setScanning(false);
      if (labelRef.current) labelRef.current.value = "";
    }
  };

  useEffect(() => {
    let active = true;
    fetchOffering(gatheringId, meId).then((saved: OfferingData | null) => {
      if (!active) return;
      setTitle(saved?.title || "");
      setPrice(saved?.price != null ? String(saved.price) : "");
      setVarietals(saved?.varietals || []);
      setSealed(!!saved?.title);
      setSealedTitle(saved?.title?.trim() || "");
      setEditing(false);
    });
    return () => { active = false; };
  }, [gatheringId, meId]);

  // The wine as it stands in the vault, so a second sealing can name what it
  // replaces. Read once when the form opens and after each successful seal.
  const [sealedTitle, setSealedTitle] = useState("");
  const [confirming, setConfirming] = useState(false);

  const seal = (replacing = false) => {
    if (!title.trim()) return;
    // Only one wine stands per soul: sealing again overwrites the first.
    if (!replacing && sealedTitle && sealedTitle !== title.trim()) { setConfirming(true); return; }
    setConfirming(false);
    const grapes = [...new Set([...varietals, ...detectVarietals(title)])];
    setVarietals(grapes);
    saveOffering(gatheringId, meId, {
      title,
      price: price !== "" && Number.isFinite(Number(price)) ? Number(price) : null,
      varietals: grapes,
    })
      // Only claim it is sealed once it truly is: the old optimistic flip
      // announced "your wine is sealed" over the top of its own error.
      .then(() => { setSealed(true); setEditing(false); setSealedTitle(title.trim()); })
      .catch((e) => alert(`Could not seal your offering: ${e.message}`));
  };
  const erase = () => {
    saveOffering(gatheringId, meId, null).catch((e) => {
      // It used to swallow this and clear the fields anyway, so a refused
      // erase looked done while the wine still stood in the vault.
      alert(`Could not erase your offering: ${(e as Error).message}`);
    });
    setTitle("");
    setPrice("");
    setVarietals([]);
    setSealed(false);
    setEditing(false);
  };

  return (
    <div style={{ borderBottom: "1px solid var(--line)", marginTop: 14, paddingBottom: 14, textAlign: "center" }}>
      {sealed && !editing ? (
        <div style={{ border: "1px solid var(--line)", borderRadius: 10, padding: "12px 14px", textAlign: "left" }}>
          <div className="eyebrow" style={{ marginBottom: 6 }}>Your offering</div>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <span className="whisper" style={{ fontSize: 14, flex: 1, minWidth: 180 }}>
              <i className="ti ti-lock" style={{ fontSize: 12, marginRight: 5 }} />
              Your wine is sealed: known only to you, until the cloths are lifted.
            </span>
            <button onClick={() => setEditing(true)} aria-label="Edit your offering" title="Edit"
              style={{ width: "auto", background: "none", border: "1px solid var(--line)", borderRadius: 8, color: "var(--gold2)", padding: "6px 9px", cursor: "pointer", display: "flex" }}>
              <i className="ti ti-pencil" style={{ fontSize: 14 }} />
            </button>
            <button onClick={erase} aria-label="Erase your offering" title="Erase"
              style={{ width: "auto", background: "none", border: "1px solid var(--line)", borderRadius: 8, color: "var(--wine)", padding: "6px 9px", cursor: "pointer", display: "flex" }}>
              <i className="ti ti-trash" style={{ fontSize: 14 }} />
            </button>
          </div>
        </div>
      ) : (
        <>
          {!editing && (
            <button onClick={() => setEditing(true)} className="lcv-shimmer-quiet"
              style={{ width: "100%", display: "flex", alignItems: "center", justifyContent: "center", gap: 8, background: "none", border: "1px solid var(--line2)", borderRadius: 10, color: "var(--gold2)", fontFamily: "'Cinzel', serif", fontSize: 10, letterSpacing: "0.14em", textTransform: "uppercase", padding: "12px 20px", cursor: "pointer" }}>
              <i className="ti ti-bottle" style={{ fontSize: 14 }} />
              Log your wine
            </button>
          )}
          <div style={{ overflow: "hidden", maxHeight: editing ? 440 : 0, opacity: editing ? 1 : 0, transform: editing ? "translateY(0)" : "translateY(-8px)", transition: "max-height 0.6s cubic-bezier(.2,.8,.25,1), opacity 0.5s ease 0.08s, transform 0.5s cubic-bezier(.2,.8,.25,1)" }}>
            <div style={{ border: "1px solid var(--line)", borderRadius: 10, padding: "12px 14px", textAlign: "left", marginTop: 2 }}>
              <div className="eyebrow" style={{ marginBottom: 4 }}>Your offering · sealed from all eyes</div>
              <p className="whisper" style={{ margin: "0 0 10px", fontSize: 14 }}>
                Log the wine you shall bring. Hidden from every other soul, even the Keiser, until the reveal.
              </p>
              {canScan && (
                <>
                  <input ref={labelRef} type="file" accept="image/*" style={{ display: "none" }}
                    onChange={(e) => { const f = e.target.files?.[0]; if (f) scanLabel(f); }} />
                  <button className="btn" style={{ marginBottom: 8, fontSize: 13 }} onClick={() => labelRef.current?.click()} disabled={scanning}>
                    <i className={`ti ti-${scanning ? "loader-2" : "camera"}`} style={{ marginRight: 7 }} />
                    {scanning ? "Reading the label…" : "Scan the label"}
                  </button>
                </>
              )}
              <div style={{ display: "flex", gap: 8, marginBottom: 8 }}>
                <input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  onBlur={() => { const hits = detectVarietals(title); if (hits.length) setVarietals((v) => [...new Set([...v, ...hits])]); checkWine(title); }}
                  placeholder="e.g. 2022 Alheit Cartology"
                  style={{ flex: 1 }}
                />
                <input
                  type="number" min="0" inputMode="numeric"
                  value={price}
                  onChange={(e) => setPrice(e.target.value)}
                  placeholder="R · optional"
                  style={{ width: 110 }}
                />
              </div>
              {scanCaveat && <p className="whisper" style={{ fontSize: 12.5, margin: "0 0 8px", lineHeight: 1.45 }}>{scanCaveat}</p>}
              {metBefore && <div style={{ marginBottom: 8 }}><MetBeforeNotice met={metBefore} /></div>}
              {twin && <TwinPopup text={twin} onClose={() => setTwin("")} />}
              {confirming && (
                <OverwriteConfirm was={sealedTitle} now={title.trim()}
                  onConfirm={() => seal(true)} onCancel={() => setConfirming(false)} />
              )}
              <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                <div style={{ flex: 1 }}>
                  <GrapePicker value={varietals} onChange={setVarietals} listId={`offer-grapes-${gatheringId}`} />
                </div>
                <button className="btn gold" style={{ width: "auto", padding: "10px 16px" }} onClick={() => seal()} disabled={!title.trim() || sealDisabled}>
                  Seal it
                </button>
              </div>
              <button onClick={() => setEditing(false)}
                style={{ width: "auto", background: "none", border: "none", color: "var(--faint)", cursor: "pointer", padding: 0, marginTop: 10, fontFamily: "'Inter', system-ui, sans-serif", fontStyle: "italic", fontSize: 13 }}>
                veil it for now
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

// The Prophecy: summoned by a button at the meeting card's tail. The vine
// speaks only once every RSVP'd soul has sealed an offering; the verdict is
// stored on the gathering the first time it is spoken, and graded at the
// reckoning. It weighs bringer history + the room's grape and price leanings.
function Prophecy({ g, members, allMeetings, isKeiser, onSpoken }: {
  g: Gathering;
  members: Member[];
  allMeetings: Gathering[];
  isKeiser: boolean;
  onSpoken: (patch: Partial<Gathering>) => void;
}) {
  const [open, setOpen] = useState(false);
  const [nudge, setNudge] = useState<"idle" | "sending" | "sent">("idle");
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [record, setRecord] = useState<{ right: number; total: number } | null>(null);
  const attendees = g.attendees || [];

  // How many answered souls have yet to seal an offering. Watched from the
  // moment the card is drawn, so the button can be DARK until the vine may
  // truly speak, rather than inviting a tap only to refuse it. null = not yet
  // counted (the gate stays shut until we know).
  // The ids of answered souls who have not yet sealed a wine (null = not yet
  // counted). The Keiser sees their names; the length drives the gate.
  const [unsealedIds, setUnsealedIds] = useState<string[] | null>(null);
  const sleepingIds = useMemo(
    () => new Set(members.filter((m) => m.active === false).map((m) => m.id)),
    [members]
  );
  const waking = useMemo(() => attendees.filter((id) => !sleepingIds.has(id)), [attendees, sleepingIds]);
  useEffect(() => {
    // An already-spoken verdict is a matter of record: it needs no gate to be
    // read back, and the vine can never un-know what it knew. The count is
    // still taken, because a soul who answers the call after the vine has
    // spoken still has a bottle with no name on it.
    let alive = true;
    // Ids alone: no soul's wine may be read here, the Keiser's own browser
    // included. See sealedOfferingMembers in src/lib/bottles.ts.
    sealedOfferingMembers(g.id)
      .then((sealedIds) => { if (alive) setUnsealedIds(waking.filter((id: string) => !sealedIds.has(id))); })
      .catch(() => { if (alive) setUnsealedIds(null); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [g.id, g.prophecy, waking.join(",")]);

  const unsealed = unsealedIds === null ? null : unsealedIds.length;
  // Who still owes a wine, by name — the Keiser's to see. The count is already
  // shared; this only puts faces to it, never what anyone logged.
  const unnamedSouls = (unsealedIds || [])
    .map((id) => members.find((m) => m.id === id)?.cult_name)
    .filter(Boolean) as string[];

  // The vine may speak only with full knowledge of the room.
  const mayConsult = !!g.prophecy || (waking.length > 0 && unsealed === 0);
  const stillUnnamed = unsealed ?? 0;

  const consult = async () => {
    setRefusal(null);
    if (open) { setOpen(false); return; }
    if (busy) return;
    // Not yet ready to speak: say why here, on the tap, instead of a silent
    // disabled button or a tooltip the reader has to go find.
    if (!mayConsult) {
      setRefusal(
        waking.length === 0
          ? "The vine speaks only once souls have answered the call, and none have yet."
          : unsealed === null
          ? "The vine cannot yet count the offerings sealed. Give it a moment, or draw the page again."
          : `The vine speaks only once every soul who has answered has sealed an offering. ${unsealed} of ${waking.length} remain unsealed.`
      );
      return;
    }
    setBusy(true);
    try {
      const annals = await fetchAnnals();
      setRecord(prophecyRecord(allMeetings, annals));
      if (!g.prophecy) {
        // THE VINE READS THE ROOM ON THE SERVER. It must weigh every wine
        // logged for the night, and no soul's browser may see another's,
        // the Keiser's least of all. The route does the reading and hands
        // back one name; its own gate and sleeping rules match these.
        const token = (await supabase?.auth.getSession())?.data.session?.access_token;
        const res = await fetch("/api/prophecy", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
          body: JSON.stringify({ gatheringId: g.id }),
        });
        const body = await res.json();
        if (!body?.ok) {
          setRefusal(body?.refusal || `The vine faltered: ${body?.error || body?.skipped || "no answer"}`);
          return;
        }
        onSpoken({ prophecy: body.verdict });
      }
      setOpen(true);
    } catch (e) {
      setRefusal(`The vine faltered: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ textAlign: "center", marginTop: 14 }}>
      <button onClick={consult} disabled={busy}
        style={{ width: "auto", display: "inline-flex", alignItems: "center", gap: 8, background: "none", border: "1px solid var(--line2)", borderRadius: 10, color: "var(--gold2)", fontFamily: "'Cinzel', serif", fontSize: 10, letterSpacing: "0.14em", textTransform: "uppercase", padding: "11px 20px", cursor: busy ? "default" : "pointer", opacity: busy ? 0.45 : 1 }}>
        <i className="ti ti-crystal-ball" style={{ fontSize: 14 }} />
        {open ? "Let it be veiled" : busy ? "Consulting…" : "Consult the Prophecy"}
      </button>
      {/* A dark button explains nothing on a phone, and the phone is what the
          table holds: `title` only ever spoke to a mouse. The shared Tip opens
          on a tap and names exactly how many offerings the vine still waits on. */}
      {/* The vine waits on bottles nobody has named. Rather than leave the
          Keiser to chase them by hand, one tap writes to each unnamed soul
          with their own one-tap link. The Council has no scheduler; this is
          the hand that stands in for one. */}
      {isKeiser && stillUnnamed > 0 && (
        <div style={{ marginTop: 10 }}>
          <button
            onClick={async () => {
              if (nudge !== "idle") return;
              setNudge("sending");
              const res = await sendEmail("name-bottle", [], { gatheringId: g.id });
              if (res.ok) setNudge("sent");
              else { setNudge("idle"); alert(`The letters would not ride: ${res.error || res.skipped || "unknown"}`); }
            }}
            disabled={nudge !== "idle"}
            style={{ width: "auto", display: "inline-flex", alignItems: "center", gap: 7, background: "none", border: "1px solid var(--line)", borderRadius: 10, color: "var(--gold2)", fontFamily: "'Inter', system-ui, sans-serif", fontStyle: "italic", fontSize: 14, padding: "8px 16px", cursor: nudge === "idle" ? "pointer" : "default", opacity: nudge === "sending" ? 0.5 : 1 }}>
            <i className="ti ti-mail-forward" style={{ fontSize: 13 }} />
            {nudge === "sent" ? "The letters have ridden" : nudge === "sending" ? "Writing…" : `Send reminder to log wine (${stillUnnamed})`}
          </button>
          {unnamedSouls.length > 0 && (
            <p className="whisper" style={{ fontSize: 13, margin: "9px 0 0", lineHeight: 1.5 }}>
              <span style={{ color: "var(--faint)" }}>Still to pour · </span>{unnamedSouls.join(" · ")}
            </p>
          )}
        </div>
      )}
      {/* When there is nothing to send, say so. A button that is simply
          absent cannot be told apart from a button that is broken, which
          cost an evening of guessing. */}
      {isKeiser && !g.prophecy && stillUnnamed === 0 && unsealed !== null && waking.length > 0 && (
        <p className="whisper" style={{ fontSize: 13, margin: "10px 0 0" }}>
          <i className="ti ti-check" style={{ fontSize: 12, marginRight: 6 }} />
          Every soul who has answered has logged a wine. Nothing to remind.
        </p>
      )}
      {isKeiser && unsealed === null && (
        <p className="whisper" style={{ fontSize: 13, margin: "10px 0 0", color: "var(--spoiled)" }}>
          <i className="ti ti-alert-triangle" style={{ fontSize: 12, marginRight: 6 }} />
          The offerings could not be counted, so the reminder is withheld.
        </p>
      )}
      <div style={{ overflow: "hidden", maxHeight: refusal ? 300 : 0, opacity: refusal ? 1 : 0, transform: refusal ? "translateY(0) scale(1)" : "translateY(-8px) scale(0.98)", transition: "max-height 0.7s cubic-bezier(.2,.8,.25,1), opacity 0.6s ease 0.1s, transform 0.6s cubic-bezier(.2,.8,.25,1) 0.05s" }}>
        {refusal && (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/site-mark.png" alt="" style={{ width: 64, height: 64, margin: "16px auto 4px", display: "block", opacity: 0.45, filter: "grayscale(0.4)" }} />
            <div className="eyebrow" style={{ fontSize: 10, letterSpacing: "0.2em", marginTop: 4 }}>The vine holds its tongue</div>
            <p className="scr" style={{ fontStyle: "italic", fontSize: 16, color: "var(--parch)", margin: "8px 12px 4px", lineHeight: 1.5 }}>
              {/* The heading above already says it: strip the prefix off the
                  body so the refusal is not read twice. Both spellings are
                  matched because the copy moved from a dash to a colon. */}
              {refusal.replace(/^The vine holds its tongue\s*[—:]\s*/, "").replace(/^The vine faltered:\s*/, "")}
            </p>
          </>
        )}
      </div>
      <div style={{ overflow: "hidden", maxHeight: open ? 420 : 0, opacity: open ? 1 : 0, transform: open ? "translateY(0) scale(1)" : "translateY(-8px) scale(0.98)", transition: "max-height 0.7s cubic-bezier(.2,.8,.25,1), opacity 0.6s ease 0.1s, transform 0.6s cubic-bezier(.2,.8,.25,1) 0.05s" }}>
        {g.prophecy && (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/site-mark.png" alt="" className="lcv-breathe" style={{ width: 74, height: 74, margin: "18px auto 4px", display: "block" }} />
            <div className="eyebrow" style={{ fontSize: 10, letterSpacing: "0.2em", marginTop: 6 }}>The vine has spoken</div>
            <div className="scr" style={{ fontFamily: "'Great Vibes', cursive", color: "var(--gold2)", fontSize: 30, lineHeight: 1.2, margin: "8px 0 2px" }}>{g.prophecy.name}</div>
            <p className="scr" style={{ fontStyle: "italic", fontSize: 15, color: "var(--parch)", margin: "0 12px", lineHeight: 1.5 }}>
              shall be crowned this night.
            </p>
            <p className="whisper" style={{ margin: "10px 0 6px", fontSize: 13 }}>
              spoken once, before the cloths · {record && record.total > 0
                ? `right ${record.right} night${record.right === 1 ? "" : "s"} of ${record.total}`
                : "the vine's first foretelling"} · graded at the reckoning
            </p>
          </>
        )}
      </div>
    </div>
  );
}

function Detail({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <div style={{ fontSize: 11, letterSpacing: "0.1em", textTransform: "uppercase", color: "var(--dim)" }}>{label}</div>
      <div>{value}</div>
    </div>
  );
}

function HostPicker({ value, members, onChange }: { value: string; members: Member[]; onChange: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div style={{ position: "relative" }}>
      <button onClick={() => setOpen((o) => !o)}
        style={{ width: "100%", background: "#080706", border: "1px solid var(--line)", borderRadius: 8, color: "var(--parch)", padding: "9px 11px", fontFamily: "'Inter', system-ui, sans-serif", fontSize: 15, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{members.find((m) => m.id === value)?.cult_name || "Choose a host"}</span>
        <i className={`ti ti-chevron-${open ? "up" : "down"}`} style={{ color: "var(--dim)" }} />
      </button>
      {open && (
        <div style={{ position: "absolute", top: "calc(100% + 4px)", left: 0, right: 0, zIndex: 40, background: "#0e0d0c", border: "1px solid var(--line2)", borderRadius: 8, maxHeight: 260, overflowY: "auto", boxShadow: "0 8px 24px rgba(0,0,0,0.6)" }}>
          {members.map((m) => (
            <button key={m.id} onClick={() => { onChange(m.id); setOpen(false); }}
              style={{ width: "100%", textAlign: "left", background: m.id === value ? "rgba(160,150,120,0.12)" : "none", border: "none", color: m.id === value ? "var(--gold2)" : "var(--parch)", padding: "10px 12px", fontFamily: "'Inter', system-ui, sans-serif", fontSize: 15, cursor: "pointer" }}>
              {m.cult_name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// One band of the RSVP roll: a label with its count, then the souls in it.
function RsvpGroup({ label, icon, ids, members, empty, dim }: {
  label: string; icon: string; ids: string[]; members: Member[]; empty?: string; dim?: boolean;
}) {
  // A resting member may still answer the call (the Keiser's decree), so a
  // sleeping soul who has answered is shown here too, marked with a moon. They
  // are never chased for an offering and never gate the vine (see `waking`);
  // this roll only lets the host see who comes.
  const souls = ids
    .map((id) => members.find((x) => x.id === id))
    .filter((mem): mem is Member => !!mem);
  if (!souls.length && !empty) return null;
  return (
    <div style={{ marginTop: 14 }}>
      <div className="eyebrow" style={{ marginBottom: 6 }}>
        <i className={`ti ${icon}`} style={{ marginRight: 4 }} />{label} · {souls.length}
      </div>
      {souls.length === 0 ? (
        <span className="whisper" style={{ fontSize: 14 }}>{empty}</span>
      ) : (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", opacity: dim ? 0.6 : 1 }}>
          {souls.map((mem) => {
            const resting = mem.active === false;
            return (
              <span key={mem.id} title={resting ? "Resting — answered while asleep" : undefined} style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "3px 10px 3px 3px", border: "1px solid var(--line)", borderRadius: 999, opacity: resting ? 0.6 : 1 }}>
                <MemberCard member={mem} size={24} />
                <span style={{ fontSize: 14 }}>{mem.cult_name}</span>
                {resting && <i className="ti ti-moon" style={{ fontSize: 12, opacity: 0.85 }} />}
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}

function MeetingBody({
  m, isCurrent, isKeiser, meId, members, onUpdate, onAttendees, onDelete, count, setCount, allMeetings,
}: {
  m: Gathering; isCurrent: boolean; isKeiser: boolean; meId: string | null; members: Member[];
  onUpdate: (patch: Partial<Gathering>) => void; onAttendees: (next: RsvpLists) => void; allMeetings?: Gathering[];
  onDelete?: () => void; count?: number; setCount?: (n: number) => void;
}) {
  const { sleeping, email: myEmail, mode: authMode, member: me } = useAuth();
  const [showGuests, setShowGuests] = useState(false);
  const [editing, setEditing] = useState(false);
  const attendees = m.attendees || [];
  const declined = m.declined || [];
  const myAnswer: RsvpAnswer = meId ? rsvpOf(m, meId) : null;
  // Only active seats take part in the RSVP at all: inactive members never
  // appear in the roll, the awaiting list, or the Keiser's on-behalf panel.
  const activeRoster = rosterOrder(members).filter((mem) => mem.active !== false);
  // Only full members (and the Keiser) are chased for an answer. An initiate
  // who has not answered stays off the roll; once they answer yes or no they
  // appear under Attending or Cannot attend like anyone else.
  const awaiting = activeRoster.filter(
    (mem) => mem.role !== "initiate" && !attendees.includes(mem.id) && !declined.includes(mem.id)
  );
  const date = fmtDate(m.gather_date);
  const time = m.gather_time || DEFAULT_GATHER_TIME;
  // The rite opens 30 minutes after the scheduled start — not before. The hook
  // re-renders the moment it opens, so the button appears without a refresh.
  const riteOpen = useRiteOpen(m);
  const showRite = isCurrent && riteOpen;

  // Refetch-before-write so two people RSVPing at once don't clobber each other.
  // Answering a call posts the night to the member's own calendar. Withdrawing
  // sends NOTHING (the Keiser's decree): the night simply stays in their
  // calendar until they take it out themselves. Only ever for THEMSELVES: the
  // Keiser answering on another's behalf sends no letter, since it is not his
  // calendar, and the route would refuse an address that is not the caller's.
  const summon = (joining: boolean) => {
    if (!joining) return;
    if (authMode !== "live" || !myEmail) return;
    sendEmail("summons", [myEmail], {
      gatheringId: m.id,
      number: m.number,
      numberRoman: toRoman(m.number),
      theme: m.theme_title || "",
      date: m.gather_date,
      time: m.gather_time || null,
      dateLabel: date,
      timeLabel: time,
      host: [m.host_name, m.host2_name].filter(Boolean).join(" & "),
      venue: m.venue_instructions || null,
      name: me?.cult_name || null,
    }).catch(() => {}); // the RSVP itself already stands; a lost letter must not undo it
  };

  // Tapping the answer already given clears it back to "no answer".
  const answer = (id: string, a: RsvpAnswer) => {
    const was = rsvpOf(m, id);
    const next = was === a ? null : a;
    return setRsvp(m.id, id, next)
      .then((lists) => {
        onAttendees(lists);
        if (id === meId) summon(next === "yes" && was !== "yes");
      })
      .catch((e) => alert(`Could not update the RSVP: ${e.message}`));
  };

  const share = () => {
    // WhatsApp markdown: *bold*
    const text =
      `*Gathering ${toRoman(m.number)}*\n\n` +
      `*Theme:* ${m.theme_title}\n` +
      `*Host:* ${[m.host_name, m.host2_name].filter(Boolean).join(" & ")}\n` +
      `*When:* ${date} · from ${time}\n` +
      (m.venue_instructions ? `*Where:* ${m.venue_instructions}\n` : "") +
      (m.rules_text ? `\n${m.rules_text}\n` : "") +
      (m.threat_text ? `\n${m.threat_text}\n` : "") +
      `\nRSVP here: http://lecouncilduvin.co.za/`;
    shareToWhatsApp(text);
  };

  return (
    <>
      <div className="card" style={{ borderColor: isCurrent ? "var(--line2)" : "var(--line)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
          <span className="tag">{isCurrent ? "This moon's theme" : `Gathering ${toRoman(m.number)}`}</span>
          <button onClick={share} title="Share to WhatsApp" aria-label="Share to WhatsApp"
            style={{ marginLeft: "auto", width: "auto", background: "none", border: "1px solid var(--line)", borderRadius: 8, color: "var(--gold2)", padding: "6px 10px", cursor: "pointer", display: "flex", alignItems: "center", gap: 5, fontFamily: "'Cinzel', serif", fontSize: 9, letterSpacing: "0.14em", textTransform: "uppercase" }}>
            <i className="ti ti-brand-whatsapp" /> Share
          </button>
          {isKeiser && (
            <button onClick={() => setEditing((e) => !e)} title="Edit details" aria-label="Edit details"
              style={{ width: "auto", background: "none", border: "1px solid var(--line)", borderRadius: 8, color: "var(--gold2)", padding: "6px 9px", cursor: "pointer", display: "flex", alignItems: "center" }}>
              <i className={`ti ti-${editing ? "check" : "pencil"}`} style={{ fontSize: 14 }} />
            </button>
          )}
          {onDelete && (
            <button onClick={onDelete} title="Cancel this gathering" aria-label="Cancel this gathering"
              style={{ width: "auto", background: "none", border: "1px solid var(--line)", borderRadius: 8, color: "var(--wine)", padding: "6px 9px", cursor: "pointer", display: "flex", alignItems: "center" }}>
              <i className="ti ti-trash" style={{ fontSize: 14 }} />
            </button>
          )}
        </div>

        {editing ? (
          <div style={{ marginTop: 8 }}>
            <label className="field" style={{ marginTop: 8 }}>Theme</label>
            <input value={m.theme_title} onChange={(e) => onUpdate({ theme_title: e.target.value })} placeholder="The theme…" />
            <label className="field">Supporting line</label>
            <textarea value={m.theme_description || ""} onChange={(e) => onUpdate({ theme_description: e.target.value })} placeholder="A line beneath the theme…" style={{ minHeight: 60 }} />
            <label className="field">Host</label>
            {/* Choosing a host loads that host's own venue instructions (from
                their profile) into this meeting — editable here without syncing
                back. Switching hosts replaces the venue with the new host's. */}
            <HostPicker
              value={m.host_id || ""}
              members={members}
              onChange={(id) => {
                const h = members.find((x) => x.id === id);
                onUpdate({ host_id: id, host_name: h?.cult_name || "", venue_instructions: h?.venue_instructions || null });
              }}
            />
            <label className="field">Co-host (optional)</label>
            {/* Both hosts earn hosting-wheel credit; the venue stays the first host's. */}
            <select value={m.host2_id || ""} onChange={(e) => {
              const h = members.find((x) => x.id === e.target.value);
              onUpdate({ host2_id: h?.id || null, host2_name: h?.cult_name || null });
            }} style={{ colorScheme: "dark" }}>
              <option value="">No co-host</option>
              {members.filter((x) => x.id !== m.host_id).map((x) => (
                <option key={x.id} value={x.id}>{x.cult_name}</option>
              ))}
            </select>
            {/* birth-fields: the iOS-safe date/time pairing (stacks on a phone). */}
            <div className="birth-fields" style={{ marginTop: 10 }}>
              <div>
                <label className="field" style={{ marginTop: 0 }}>Date</label>
                <input type="date" value={m.gather_date} onChange={(e) => onUpdate({ gather_date: e.target.value })} onClick={(e) => (e.currentTarget as HTMLInputElement).showPicker?.()} style={{ cursor: "pointer" }} />
              </div>
              <div>
                <label className="field" style={{ marginTop: 0 }}>Time</label>
                <input type="time" value={time} onChange={(e) => onUpdate({ gather_time: e.target.value })} onClick={(e) => (e.currentTarget as HTMLInputElement).showPicker?.()} style={{ cursor: "pointer" }} />
              </div>
            </div>
            <button className="btn gold" style={{ marginTop: 12 }} onClick={() => setEditing(false)}>Done</button>
          </div>
        ) : (
          <>
            <div className="disp" style={{ fontSize: 20, margin: "8px 0 4px" }}>{m.theme_title}</div>
            {m.theme_description && <p className="whisper" style={{ margin: 0, fontSize: 15 }}>{m.theme_description}</p>}
            {/* full-bleed rule under the theme, kin to the member card's bands */}
            <div style={{ borderTop: "1px solid var(--gold)", margin: "14px -16px" }} />
            {showRite && (
              <Link href="/rite" className="btn gold" style={{ display: "block", textDecoration: "none", fontSize: 16, textAlign: "center", margin: "16px 0 4px" }}>
                Enter the rite
              </Link>
            )}
            {meId && <Offering gatheringId={m.id} meId={meId} />}
            <div style={{ display: "flex", gap: 22, marginTop: 16, flexWrap: "wrap" }}>
              <Detail label={m.host2_name ? "Hosts" : "Host"} value={<span className="scr" style={{ fontSize: 16 }}>{[m.host_name, m.host2_name].filter(Boolean).join(" & ")}</span>} />
              <Detail label="The night" value={<span style={{ color: "var(--parch)" }}>{date} · from {time}</span>} />
              <Detail label="Vessels" value={<span style={{ color: "var(--parch)" }}>{(isCurrent && count) || m.wine_count} cloaked</span>} />
            </div>
          </>
        )}

        {/* These blocks become editable together when the Keiser toggles the
            pencil at the top of the card — no per-block edit buttons. */}
        <div style={{ borderTop: "1px solid var(--line)", marginTop: 14, paddingTop: 12 }}>
          <div className="eyebrow" style={{ marginBottom: 6 }}>Theme</div>
          {editing ? (
            <textarea value={m.theme_detail ?? ""} onChange={(e) => onUpdate({ theme_detail: e.target.value || null })} placeholder="The theme, told in full…" style={{ minHeight: 90 }} />
          ) : m.theme_detail ? (
            <p style={{ margin: 0, fontSize: 14, lineHeight: 1.6, color: "var(--parch)" }}>{m.theme_detail}</p>
          ) : (
            <p className="whisper" style={{ margin: 0, fontSize: 14 }}>The theme awaits its telling.</p>
          )}
        </div>

        <div style={{ marginTop: 12 }}>
          <div className="eyebrow" style={{ marginBottom: 6 }}>Rules</div>
          {editing ? (
            <textarea value={m.rules_text ?? DEFAULT_RULES} onChange={(e) => onUpdate({ rules_text: e.target.value })} style={{ minHeight: 90 }} />
          ) : (
            <p style={{ margin: 0, fontSize: 14, lineHeight: 1.6, color: "var(--parch)" }}>{m.rules_text || DEFAULT_RULES}</p>
          )}
        </div>

        <div style={{ marginTop: 12 }}>
          <div className="eyebrow" style={{ marginBottom: 6, color: "var(--wine)" }}>By decree of the Keiser</div>
          {editing ? (
            <textarea value={m.threat_text ?? DEFAULT_THREAT} onChange={(e) => onUpdate({ threat_text: e.target.value })} style={{ minHeight: 90 }} />
          ) : (
            <p style={{ margin: 0, fontSize: 14, lineHeight: 1.6, color: "var(--dim)" }}>{m.threat_text || DEFAULT_THREAT}</p>
          )}
        </div>

        <div style={{ marginTop: 12 }}>
          <div className="eyebrow" style={{ marginBottom: 6 }}>Venue details</div>
          {editing ? (
            <textarea value={m.venue_instructions ?? ""} onChange={(e) => onUpdate({ venue_instructions: e.target.value || null })} placeholder="Gate codes, parking, the way in…" style={{ minHeight: 70 }} />
          ) : m.venue_instructions ? (
            <p style={{ margin: 0, fontSize: 14, lineHeight: 1.6, color: "var(--parch)" }}>{m.venue_instructions}</p>
          ) : (
            <p className="whisper" style={{ margin: 0, fontSize: 14 }}>The host has not yet marked the way.</p>
          )}
        </div>

        {/* RSVP — the last section of the card */}
        <div style={{ borderTop: "1px solid var(--line)", marginTop: 14, paddingTop: 12 }}>
        <div className="eyebrow" style={{ marginBottom: 8 }}>Who answers the call</div>
        {meId && (
          <>
            <div style={{ display: "flex", gap: 8 }}>
              <button
                className={`btn${myAnswer === "yes" ? " gold" : ""}`}
                onClick={() => answer(meId, "yes")}
                aria-pressed={myAnswer === "yes"}
              >
                <i className="ti ti-check" style={{ marginRight: 5 }} />I shall attend
              </button>
              <button
                className={`btn${myAnswer === "no" ? " declined" : ""}`}
                onClick={() => answer(meId, "no")}
                aria-pressed={myAnswer === "no"}
              >
                <i className="ti ti-x" style={{ marginRight: 5 }} />I shall not
              </button>
            </div>
            <p className="whisper" style={{ margin: "6px 0 0", fontSize: 13, textAlign: "center" }}>
              {myAnswer === "yes" && "You have answered: attending. Tap again to withdraw your answer."}
              {myAnswer === "no" && "You have answered: not attending. Tap again to withdraw your answer."}
              {myAnswer === null && "You have not yet answered the call."}
              {sleeping && " Your seat rests, yet the Council still marks your answer."}
            </p>
          </>
        )}

        <RsvpGroup label="Attending" icon="ti-check" ids={attendees} members={members} empty="No souls have answered yes yet." />
        <RsvpGroup label="Cannot attend" icon="ti-x" ids={declined} members={members} dim />
        <RsvpGroup label="Awaiting reply" icon="ti-hourglass" ids={awaiting.map((x) => x.id)} members={members} dim />

        {isKeiser && (
          <div style={{ marginTop: 10 }}>
            <button onClick={() => setShowGuests((s) => !s)} style={{ width: "auto", background: "none", border: "none", cursor: "pointer", color: "var(--dim)", padding: 0, fontFamily: "'Inter', system-ui, sans-serif", fontStyle: "italic", fontSize: 14 }}>
              <i className="ti ti-users" style={{ marginRight: 5 }} />RSVP on their behalf {showGuests ? "▾" : "▸"}
            </button>
            {showGuests && (
              <div style={{ marginTop: 8 }}>
                {activeRoster.map((mem) => {
                  const a = rsvpOf(m, mem.id);
                  const pick = (val: "yes" | "no") => (
                    <button
                      onClick={() => answer(mem.id, val)}
                      aria-label={`${mem.cult_name}: ${val === "yes" ? "attending" : "not attending"}`}
                      aria-pressed={a === val}
                      className={`rsvp-pick${a === val ? (val === "yes" ? " on-yes" : " on-no") : ""}`}
                    >
                      <i className={`ti ${val === "yes" ? "ti-check" : "ti-x"}`} />
                    </button>
                  );
                  return (
                    <div key={mem.id} className="rk" style={{ padding: "8px 0" }}>
                      <MemberCard member={mem} size={26} />
                      <span style={{ flex: 1 }}>{mem.cult_name}</span>
                      <span className="whisper" style={{ fontSize: 13, marginRight: 4 }}>
                        {a === "yes" ? "attending" : a === "no" ? "not attending" : "no answer"}
                      </span>
                      {pick("yes")}
                      {pick("no")}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
        {isCurrent && allMeetings && (
          <Prophecy g={m} members={members} allMeetings={allMeetings} isKeiser={isKeiser} onSpoken={onUpdate} />
        )}
        </div>
      </div>

      {/* Count (keiser) — current meeting only */}
      {isCurrent && (
        <>
          {isKeiser && setCount && (
            <div className="card" style={{ marginTop: 12, display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
              <div style={{ flex: 1, minWidth: 180 }}>
                <div className="eyebrow">Set the count · Keiser</div>
                <div className="whisper" style={{ fontSize: 14 }}>How many bottles convene tonight?</div>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flex: "none" }}>
                <button className="btn" style={{ width: 38, padding: "9px 0", textAlign: "center" }} onClick={() => setCount((count || 1) - 1)} disabled={(count || 1) <= 1} aria-label="One fewer bottle"><i className="ti ti-minus" /></button>
                <span className="disp" style={{ fontSize: 22, minWidth: 26, textAlign: "center" }}>{count}</span>
                <button className="btn" style={{ width: 38, padding: "9px 0", textAlign: "center" }} onClick={() => setCount((count || 1) + 1)} aria-label="One more bottle"><i className="ti ti-plus" /></button>
              </div>
            </div>
          )}

        </>
      )}
    </>
  );
}

function FutureCard({ m, isKeiser, meId, members, onUpdate, onAttendees, onDelete }: { m: Gathering; isKeiser: boolean; meId: string | null; members: Member[]; onUpdate: (patch: Partial<Gathering>) => void; onAttendees: (next: RsvpLists) => void; onDelete?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="card" style={{ marginBottom: 12 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <button onClick={() => setOpen((o) => !o)} style={{ flex: 1, background: "none", border: "none", cursor: "pointer", display: "flex", alignItems: "center", gap: 10, textAlign: "left", padding: 0 }}>
          <i className={`ti ti-chevron-${open ? "down" : "right"}`} style={{ color: "var(--gold)" }} />
          <div style={{ flex: 1 }}>
            <div className="disp" style={{ fontSize: 16 }}>{m.theme_title}</div>
            <div className="whisper" style={{ fontSize: 14 }}>Gathering {toRoman(m.number)} · {fmtDate(m.gather_date)}</div>
          </div>
        </button>
        {onDelete && (
          <button onClick={onDelete} title="Cancel this gathering" aria-label="Cancel this gathering"
            style={{ width: "auto", background: "none", border: "1px solid var(--line)", borderRadius: 8, color: "var(--wine)", padding: "6px 9px", cursor: "pointer", flex: "none" }}>
            <i className="ti ti-trash" style={{ fontSize: 14 }} />
          </button>
        )}
      </div>
      {open && (
        <div style={{ marginTop: 12 }}>
          <MeetingBody m={m} isCurrent={false} isKeiser={isKeiser} meId={meId} members={members} onUpdate={onUpdate} onAttendees={onAttendees} />
        </div>
      )}
    </div>
  );
}

export default function Convene() {
  const { mode, role, member, sleeping } = useAuth();
  const isKeiser = role === "keiser";
  // Live: act as the real signed-in member. Demo: the role-mapped stand-in.
  const meId = mode === "live" ? member?.id ?? null : role === "keiser" ? "m-keiser" : role === "member" ? "m-larissa" : null;

  const [meetings, setMeetings] = useState<Gathering[]>([]);
  // Live: start empty until the real roster arrives — the demo seeds carry
  // fake ids ("m-larissa") that a live insert would reject as invalid uuids.
  const [members, setMembers] = useState<Member[]>(mode === "live" ? [] : seedMembers);
  const [newHost, setNewHost] = useState("");
  const [newHost2, setNewHost2] = useState("");
  const [hostOpen, setHostOpen] = useState(false);

  useEffect(() => {
    // Last snapshot instantly, fresh truth right behind (lib/swr.ts).
    swr("gatherings", fetchGatherings, setMeetings);
    if (mode === "live" && supabase) {
      swr("members", async () => {
        const { data, error } = await supabase!.from("members").select("*");
        if (error) throw new Error(error.message);
        return (data || []) as Member[];
      }, (list) => { setMembers(list); setNewHost((h) => h || list[0]?.id || ""); });
    } else {
      const list = loadMembers();
      setMembers(list);
      setNewHost((h) => h || list[0]?.id || "");
    }
  }, [mode]);

  // The convening never shows a concluded night: no upcoming gathering means
  // a bare table, not the most recent past event (that lives in the codex).
  const current = pickUpcoming(meetings);
  // Gatherings to come: only nights still ahead and not yet revealed — the
  // sixteen imported historical nights live in the codex, not here.
  const today = new Date().toISOString().slice(0, 10);
  const future = meetings.filter((m) =>
    m.id !== current?.id && m.status !== "revealed" && (m.gather_date || "") >= today);
  const [count, setCount] = useWineCount(current);

  const [newTheme, setNewTheme] = useState("");
  const [newDate, setNewDate] = useState("");

  // Every local mutation also refreshes the swr snapshot, so navigating away
  // and back never repaints a pre-edit list (and a fresh summon never looks
  // like it failed).
  const setMeetingsAndSnapshot = (next: Gathering[]) => {
    setMeetings(next);
    writeSwr("gatherings", next);
  };

  const updateMeeting = (id: string, patch: Partial<Gathering>) => {
    setMeetingsAndSnapshot(meetings.map((m) => (m.id === id ? { ...m, ...patch } : m)));
    updateGathering(id, patch).catch((e) => alert(`Could not save the meeting: ${e.message}`));
  };

  // RSVP already persisted via setRsvp (refetch-before-write); this only
  // syncs the local view, so we don't re-write (and re-clobber) the array.
  const setAttendeesLocal = (id: string, next: RsvpLists) =>
    setMeetingsAndSnapshot(meetings.map((m) => (m.id === id ? { ...m, ...next } : m)));

  const deleteMeeting = (id: string) => {
    setMeetingsAndSnapshot(meetings.filter((m) => m.id !== id));
    deleteGathering(id).catch((e) => alert(`Could not cancel the meeting: ${e.message}`));
  };

  const addMeeting = async () => {
    const title = newTheme.trim();
    if (!title || !newDate) return;
    const host = members.find((m) => m.id === newHost);
    const host2 = members.find((m) => m.id === newHost2 && m.id !== newHost);
    const nextNum = Math.max(0, ...meetings.map((m) => m.number)) + 1;
    const draft: Gathering = {
      id: `g-${Date.now()}`, number: nextNum, moon_label: "A moon to come",
      theme_title: title, theme_description: null,
      host_id: host?.id || null, host_name: host?.cult_name || "",
      host2_id: host2?.id || null, host2_name: host2?.cult_name || null,
      gather_date: newDate, gather_time: DEFAULT_GATHER_TIME,
      status: "upcoming", wine_count: 6,
      rules_text: DEFAULT_RULES, threat_text: DEFAULT_THREAT,
      venue_instructions: host?.venue_instructions || null, attendees: [],
    };
    try {
      const saved = await createGathering(draft);
      setMeetingsAndSnapshot([...meetings, saved].sort((a, b) => a.gather_date.localeCompare(b.gather_date)));
      setNewTheme(""); setNewDate("");
    } catch (e) {
      alert(`Could not summon the gathering: ${(e as Error).message}`);
    }
  };

  return (
    <section>
      <h1 className="disp" style={{ fontSize: 18, fontWeight: 500 }}>The convening</h1>
      <p style={{ color: "var(--dim)", fontSize: 14, marginTop: 2 }}>
        {current ? `${current.moon_label} · gathering ${toRoman(current.number)}` : "No gathering is scheduled."}
      </p>
      <div className="moons" style={{ margin: "10px 0 6px" }} aria-hidden="true">
        <i className="ti ti-moon-stars" /><i className="ti ti-moon" /><i className="ti ti-circle-dashed" />
      </div>

      {current ? (
        <MeetingBody m={current} isCurrent isKeiser={isKeiser} meId={meId} members={members} allMeetings={meetings} onUpdate={(p) => updateMeeting(current.id, p)} onAttendees={(next) => setAttendeesLocal(current.id, next)} onDelete={isKeiser ? () => deleteMeeting(current.id) : undefined} count={count} setCount={setCount} />
      ) : (
        <div className="card"><p className="whisper" style={{ margin: 0, fontSize: 15 }}>
          The table is bare. {isKeiser ? "Summon a gathering below." : "No gathering has yet been summoned."}
        </p></div>
      )}

      {isKeiser && (
        <>
          <MoonDivider />
          <div className="eyebrow" style={{ margin: "0 0 10px", fontSize: 14, textAlign: "center" }}>Gatherings to come</div>
          {future.map((m) => (
            <FutureCard key={m.id} m={m} isKeiser={isKeiser} meId={meId} members={members} onUpdate={(p) => updateMeeting(m.id, p)} onAttendees={(next) => setAttendeesLocal(m.id, next)} onDelete={() => deleteMeeting(m.id)} />
          ))}

          <div className="card">
            <div className="eyebrow" style={{ marginBottom: 8, fontSize: 14 }}>Summon a new gathering · Keiser</div>
            <input value={newTheme} onChange={(e) => setNewTheme(e.target.value)} placeholder="The theme…" style={{ marginBottom: 8 }} />
            {/* birth-fields: the iOS-safe pairing. A native date input on iPhone
                keeps a fixed intrinsic width and spilled into the host field. */}
            <div className="birth-fields" style={{ gap: 8 }}>
              <div>
                <label className="eyebrow" htmlFor="new-gathering-date" style={{ display: "block", fontSize: 9.5, marginBottom: 4 }}>
                  The night
                </label>
                <input
                  id="new-gathering-date"
                  type="date"
                  value={newDate}
                  onChange={(e) => setNewDate(e.target.value)}
                  onClick={(e) => (e.currentTarget as HTMLInputElement).showPicker?.()}
                  aria-label="Date of the gathering"
                  style={{ cursor: "pointer" }}
                />
              </div>
              <div style={{ position: "relative" }}>
                <span className="eyebrow" style={{ display: "block", fontSize: 9.5, marginBottom: 4 }}>The host</span>
                <button
                  onClick={() => setHostOpen((o) => !o)}
                  style={{ width: "100%", background: "#080706", border: "1px solid var(--line)", borderRadius: 8, color: "var(--parch)", padding: "9px 11px", fontFamily: "'Inter', system-ui, sans-serif", fontSize: 15, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}
                >
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {members.find((m) => m.id === newHost)?.cult_name}
                  </span>
                  <i className={`ti ti-chevron-${hostOpen ? "up" : "down"}`} style={{ color: "var(--dim)" }} />
                </button>
                {hostOpen && (
                  <div style={{ position: "absolute", top: "calc(100% + 4px)", left: 0, right: 0, zIndex: 40, background: "#0e0d0c", border: "1px solid var(--line2)", borderRadius: 8, maxHeight: 260, overflowY: "auto", boxShadow: "0 8px 24px rgba(0,0,0,0.6)" }}>
                    {members.map((m) => (
                      <button
                        key={m.id}
                        onClick={() => { setNewHost(m.id); setHostOpen(false); }}
                        style={{ width: "100%", textAlign: "left", background: m.id === newHost ? "rgba(160,150,120,0.12)" : "none", border: "none", color: m.id === newHost ? "var(--gold2)" : "var(--parch)", padding: "10px 12px", fontFamily: "'Inter', system-ui, sans-serif", fontSize: 15, cursor: "pointer" }}
                      >
                        {m.cult_name}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
            <label className="field" style={{ marginTop: 10 }}>Co-host (optional)</label>
            <select value={newHost2} onChange={(e) => setNewHost2(e.target.value)} style={{ colorScheme: "dark" }}>
              <option value="">No co-host</option>
              {members.filter((m) => m.id !== newHost).map((m) => (
                <option key={m.id} value={m.id}>{m.cult_name}</option>
              ))}
            </select>
            <button className="btn gold" style={{ marginTop: 10 }} onClick={addMeeting} disabled={!newTheme.trim() || !newDate}>
              Summon it
            </button>
          </div>
        </>
      )}
    </section>
  );
}
