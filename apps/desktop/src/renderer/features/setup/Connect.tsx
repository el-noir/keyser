// Choosing who answers: a provider, its key or sign-in, and a model. The first start and Settings both use it.
import { useEffect, useState, type ReactNode } from "react";
import type { ProviderRow } from "@protocol/messages.ts";
import { errorText } from "@/lib/words.ts";
import { account, refreshAccount, useApp } from "@/state/app.ts";
import { KeyStep } from "./KeyStep.tsx";
import { ModelStep, type Chosen } from "./ModelStep.tsx";
import { Providers } from "./Providers.tsx";
import { FoundStep, SignInStep } from "./SignInStep.tsx";

type Step = { at: "provider" } | { at: "key"; provider: ProviderRow } | { at: "found"; provider: ProviderRow } | { at: "browser"; provider: ProviderRow } | { at: "model"; provider: ProviderRow };

export interface Connected extends Chosen {
  provider: ProviderRow;
}

/** `intro` is what stands above the list of providers. `onCancel` is offered there when there is something to go back to. */
export function Connect({ intro, onDone, onCancel }: { intro: ReactNode; onDone: (connected: Connected) => void; onCancel?: () => void }) {
  const state = useApp((s) => s.account);
  const [step, setStep] = useState<Step>({ at: "provider" });
  const [trouble, setTrouble] = useState("");
  const go = (next: Step) => {
    setTrouble("");
    setStep(next);
  };
  const run = async (work: Promise<unknown>, then: () => void) => {
    setTrouble("");
    try {
      await work;
      then();
    } catch (e) {
      setTrouble(errorText(e));
    }
  };
  const toModel = (provider: ProviderRow) => refreshAccount().then(() => go({ at: "model", provider }));
  const startSignIn = (provider: ProviderRow) => {
    useApp.setState({ signInUrl: "" });
    go({ at: "browser", provider });
    // A plan that shows a code only opens the page here; the person pastes the code to finish. The rest finishes on its own.
    if (provider.needsCode) return void run(account("signIn", { provider: provider.id }), () => {});
    void run(account("signIn", { provider: provider.id }), () => void toModel(provider));
  };
  const leaveSignIn = () => {
    void account("cancelSignIn").catch(() => {});
    useApp.setState({ signInUrl: "" });
    go({ at: "provider" });
  };
  const pick = (provider: ProviderRow) => {
    // A sign-in that another program made is never used without saying so.
    if (provider.ready && provider.borrowedFrom) return go({ at: "found", provider });
    if (provider.ready) return go({ at: "model", provider });
    if (provider.signIn === "key") return go({ at: "key", provider });
    if (provider.signIn === "browser") return startSignIn(provider);
    setTrouble(`${provider.name} is not running on this computer. Start it, then choose it again.`);
    void refreshAccount();
  };
  // Esc goes one step back, as it does in the terminal's setup.
  useEffect(() => {
    const press = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || useApp.getState().confirm) return;
      if (step.at === "browser") leaveSignIn();
      else if (step.at !== "provider") go({ at: "provider" });
      else onCancel?.();
    };
    addEventListener("keydown", press);
    return () => removeEventListener("keydown", press);
  });
  return (
    <div className="connect"><div className="step-in" key={step.at}>
      {step.at === "provider" && (
        <>
          {intro}
          <Providers rows={state?.providers} onPick={pick} />
        </>
      )}
      {step.at === "key" && <KeyStep provider={step.provider} trouble={trouble} onBack={() => go({ at: "provider" })} onSave={(key) => run(account("saveKey", { provider: step.provider.id, key }), () => void toModel(step.provider))} />}
      {step.at === "found" && <FoundStep provider={step.provider} onContinue={() => go({ at: "model", provider: step.provider })} onOther={() => startSignIn(step.provider)} onBack={() => go({ at: "provider" })} />}
      {step.at === "browser" && <SignInStep provider={step.provider} onBack={leaveSignIn} onCode={(code) => run(account("submitCode", { code }), () => void toModel(step.provider))} />}
      {step.at === "model" && <ModelStep provider={step.provider} onBack={() => go({ at: "provider" })} onDone={(chosen) => onDone({ ...chosen, provider: step.provider })} {...(step.provider.signIn === "key" ? { onChangeKey: () => go({ at: "key", provider: step.provider }) } : {})} />}
      {trouble && step.at !== "key" && <div className="trouble" role="alert">{trouble}</div>}
      {step.at === "provider" && onCancel && <div className="foot"><button className="button" onClick={onCancel}>Cancel</button></div>}
    </div></div>
  );
}
