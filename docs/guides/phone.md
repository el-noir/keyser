# Keyser from your phone

With the desktop app open on your computer, your phone can show what Keyser is doing there and answer its questions.
There is nothing to install on the phone: it opens a page that the app serves on your own network.

It works while the phone is on the same Wi-Fi as the computer and the app is running, with its window open or
[closed](desktop.md). It is off until you turn it on.

## Connect a phone

1. In the desktop app, choose **Phone** at the side, then **Turn on**. On Windows, the first time, the system asks
   whether Keyser may use the network. Choose **Allow**, for private networks.
2. Put the phone on the same Wi-Fi as the computer. Point its camera at the code in the window and open the link.
3. The phone shows a four-digit number. The app shows the same number and asks whether to let the phone in. Choose
   **Allow**.

The phone keeps a key from then on. Open the same page again, from a bookmark or the home screen, and it connects
without a code.

If the phone cannot open the link, the computer may be on more than one network. The window then offers its other
addresses; try the next one. A guest Wi-Fi usually keeps devices apart, so use the main one.

## What you can do from the phone

- See every chat that is open in the app: which ones are working, which are waiting for your answer, which are done.
- Open a chat and read all of it: what was said, each step, the plan, the proof receipt.
- Answer a question: say yes or no to a command or a change, pick one of the agent's choices, or write your own answer.
- Send a message, also while Keyser works.
- Stop the work.

A phone cannot open folders or files, start a chat, change the model or the settings, or use the terminals. Those stay
on the computer.

## How it is kept safe

- **Nothing leaves your network.** The phone talks to the computer directly. There is no account and no outside
  service in between.
- **A code works once, for five minutes,** and only while the window that shows it is open.
- **You say yes on the computer** to every new phone, after comparing the number both show. Someone who photographed
  the code still does not get in without that yes.
- **Everything is sealed.** After the page itself and two opening lines, every message between the phone and the
  computer is encrypted and checked with a key made for that connection (X25519, XSalsa20-Poly1305). A message that
  is changed, repeated or out of order ends the connection.
- **A phone can be removed** in the same window. It is disconnected at once and needs a new code and a new yes.
  Turning the switch off disconnects every phone and stops listening.
- The keys of the phones you let in are in `phone.json` in your Keyser folder, readable only by your account.

What this does not protect against: the page is sent to the phone over plain `http`, because a browser accepts no
certificate for an address on a home network. Someone who controls your Wi-Fi at the moment the phone loads the page
could hand it a different page. Use it on a network you trust, not on a shared or public one.

## Limits for now

- Same network only. To reach the computer from elsewhere, a private network app such as Tailscale on both devices
  works, with the computer's address in that network chosen in the window.
- The phone does not notify you while its page is closed. Browsers allow that only for pages served over `https`.
- If the computer gets a new address from the router, the phone's saved page no longer finds it. Scan a new code.
- It needs the desktop app. `keyser` in a terminal has no phone screen yet.
