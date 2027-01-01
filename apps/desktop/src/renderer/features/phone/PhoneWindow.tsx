// Using Keyser from a phone: turning it on, the code a new phone scans, the yes that lets it in, and the phones that
// were let in. The code is only there while this window is open, and a new one is made whenever one runs out.
import { DeviceMobile, ShieldCheck, WifiHigh, X } from "@phosphor-icons/react";
import qrcode from "qrcode-generator";
import { useEffect, useMemo, useState } from "react";
import type { PhoneState } from "@protocol/phone.ts";
import { MenuButton } from "@/components/Menu.tsx";
import { phone, useApp } from "@/state/app.ts";
import "./phone.css";

/** The link as a code a camera reads: dark squares on white, whatever the theme, with the quiet edge scanners need. */
export function Code({ link }: { link: string }) {
  const path = useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(link);
    qr.make();
    const n = qr.getModuleCount();
    let d = "";
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + 2} ${r + 2}h1v1h-1z`;
    return { d, size: n + 4 };
  }, [link]);
  return <svg className="code" viewBox={`0 0 ${path.size} ${path.size}`} role="img" aria-label="The code to scan with your phone" shapeRendering="crispEdges"><rect width={path.size} height={path.size} fill="#fff" /><path d={path.d} fill="#111" /></svg>;
}

const ago = (time: number, now: number) => {
  const minutes = Math.round((now - time) / 60_000);
  return minutes < 1 ? "a moment ago" : minutes < 60 ? `${minutes} min ago` : minutes < 48 * 60 ? `${Math.round(minutes / 60)} h ago` : `${Math.round(minutes / 1440)} days ago`;
};

export function PhoneWindow() {
  const state = useApp((s) => s.phones);
  const windows = useApp((s) => s.boot?.platform === "win32");
  const [now, setNow] = useState(Date.now());
  const close = () => useApp.setState({ phone: false });
  useEffect(() => {
    void phone({ do: "state" });
    const timer = setInterval(() => setNow(Date.now()), 1000);
    // Esc closes this wherever the focus is: the button that had it may be gone, as Allow is once it was pressed.
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || useApp.getState().confirm) return;
      e.stopPropagation();
      close();
    };
    window.addEventListener("keydown", key, true);
    return () => {
      clearInterval(timer);
      window.removeEventListener("keydown", key, true);
      // The code is not left lying about once nobody is looking at it.
      if (useApp.getState().phones?.on) void window.keyser.call("phone", { do: "uninvite" }).then((phones) => useApp.setState({ phones })).catch(() => {});
    };
  }, []);
  // While this is open and on, there is always a code to scan, unless a phone is waiting for its yes.
  const wanted = state?.on && !state.asking && (!state.invite || state.invite.until <= now);
  useEffect(() => {
    if (wanted) void phone({ do: "invite", ...(state?.invite ? { address: state.invite.address } : {}) });
  }, [wanted]);
  const left = state?.invite ? Math.max(0, Math.ceil((state.invite.until - now) / 1000)) : 0;
  return (
    <div className="veil" onMouseDown={(e) => e.target === e.currentTarget && close()} onKeyDown={(e) => e.stopPropagation()}>
      <section className="phone-window" role="dialog" aria-label="Use Keyser from your phone">
        <header>
          <DeviceMobile size={18} />
          <h2>Use Keyser from your phone</h2>
          {state && <button className="switch" role="switch" aria-checked={state.on} aria-label="Let phones connect" data-tip={state.on ? "Turn off. Every phone is disconnected." : "Turn on"} onClick={() => void phone({ do: state.on ? "off" : "on" })} />}
          <button className="icon-button" aria-label="Close" data-tip="Close" data-keys="Esc" autoFocus onClick={close}><X size={15} /></button>
        </header>
        {!state ? <div className="phone-off" />
          : state.error ? <div className="phone-off"><p className="trouble">{state.error}</p><button className="button main" onClick={() => void phone({ do: "on" })}>Try again</button></div>
          : !state.on ? (
            <div className="phone-off">
              <p>See what Keyser is doing and answer its questions from your phone, while the phone is on the same Wi-Fi as this computer.</p>
              <ul>
                <li><WifiHigh size={16} /><span>Nothing leaves your own network. No account and no outside service.</span></li>
                <li><ShieldCheck size={16} /><span>A phone gets in only with a code from this window and your yes here. Everything it sends and gets is scrambled.</span></li>
              </ul>
              <button className="button main" onClick={() => void phone({ do: "on" })}>Turn on</button>
            </div>
          ) : (
            <div className="phone-on">
              {state.asking ? <Asking asking={state.asking} /> : (
                <div className="scan">
                  {state.invite ? <Code link={state.invite.link} /> : <div className="code empty" />}
                  <div>
                    <ol>
                      <li>Put your phone on the same Wi-Fi as this computer.</li>
                      <li>Point its camera at the code and open the link.</li>
                      <li>Say yes here when Keyser asks.</li>
                    </ol>
                    <p className="dim">{state.invite ? <>This code works once, for {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")} more. </> : null}{windows ? "If Windows asks whether Keyser may use the network, choose Allow." : ""}</p>
                    <Address state={state} />
                  </div>
                </div>
              )}
              <Devices state={state} now={now} />
            </div>
          )}
      </section>
    </div>
  );
}

function Asking({ asking }: { asking: NonNullable<PhoneState["asking"]> }) {
  return (
    <div className="asking" role="alert">
      <b>{asking.name} wants to connect</b>
      <p>Let it in only if your phone shows this number.</p>
      <div className="number" aria-label={`The number is ${asking.number.split("").join(" ")}`}>{asking.number.split("").map((d, i) => <span key={i}>{d}</span>)}</div>
      <div className="buttons">
        <button className="button main" onClick={() => void phone({ do: "allow" })}>Allow</button>
        <button className="button" autoFocus onClick={() => void phone({ do: "refuse" })}>No</button>
      </div>
    </div>
  );
}

/** Which of this computer's addresses the code leads to. Only worth showing when there is a choice to make. */
function Address({ state }: { state: PhoneState }) {
  if (!state.addresses.length) return <p className="trouble">This computer is not on a network a phone could reach. Connect it to your Wi-Fi.</p>;
  const at = state.invite?.address ?? state.addresses[0]!.address;
  if (state.addresses.length === 1) return <p className="dim where">This computer is at <span className="mono">{at}</span></p>;
  return (
    <p className="dim where">This computer is at <MenuButton className="button" label="This computer's address" items={state.addresses.map((a) => ({ label: a.address, detail: a.network, chosen: a.address === at, act: () => void phone({ do: "invite", address: a.address }) }))}><span className="mono">{at}</span></MenuButton>
    <span>Phone cannot open the link? Try another address.</span></p>
  );
}

function Devices({ state, now }: { state: PhoneState; now: number }) {
  if (!state.devices.length) return <p className="dim none">No phone has been let in yet.</p>;
  return (
    <div className="devices">
      <h3>Phones you let in</h3>
      {state.devices.map((d) => (
        <div key={d.id} className="device">
          <DeviceMobile size={16} />
          <div><div>{d.name}</div><div className="dim">{d.online ? <><i className="live" />Connected now</> : `Last here ${ago(d.seen, now)}`}</div></div>
          <button className="button" onClick={() => useApp.setState({ confirm: { title: `Remove ${d.name}?`, detail: "It is disconnected at once and cannot come back without a new code and your yes.", buttons: [{ label: "Remove", act: () => void phone({ do: "remove", device: d.id }) }, { label: "Cancel" }] } })}>Remove</button>
        </div>
      ))}
    </div>
  );
}
