"use client";

import { ArrowLeft, Copy } from "lucide-react";
import { useState } from "react";
import { usePlanner } from "@/components/PlannerProvider";

/** Turns on the inbox for the Telegram bot and shows the code for the bot's settings. */
export function TelegramPanel({ onBack }: { onBack: () => void }) {
  const planner = usePlanner();
  const [code, setCode] = useState("");
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function show() {
    setBusy(true);
    setMessage("");
    try {
      setCode(await planner.inboxCode());
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Couldn’t turn on the inbox.");
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
    } catch {
      setCopied(false); // the code can still be selected by hand
    }
  }

  return (
    <>
      <div className="accountHead">
        <button type="button" className="footerButton" onClick={onBack} aria-label="Back"><ArrowLeft size={16} /></button>
        <h2>Telegram inbox</h2>
        <span />
      </div>
      <p className="authNote">
        Tasks sent to your Telegram bot appear on the Personal tab, in “From family” or “3D Print”.
        The bot can’t read your list: it sees only the tasks it has sent, and can show them to the sender.
        When you complete such a task, the bot tells the sender.
      </p>
      {code ? (
        <>
          <p className="authNote">Put this code into the bot’s settings as MAILBOX_CODE:</p>
          <code className="recoveryCode mailboxCode">{code}</code>
          <button type="button" className="ghost" onClick={() => void copy()}><Copy size={15} /> {copied ? "Copied" : "Copy"}</button>
        </>
      ) : (
        <button type="button" className="primary" disabled={busy} onClick={() => void show()}>{busy ? "Please wait…" : "Show the code for the bot"}</button>
      )}
      {message && <p className="authError" role="alert">{message}</p>}
    </>
  );
}
