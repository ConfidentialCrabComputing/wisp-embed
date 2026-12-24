---
description: "A tour of the Console: each screen, the Copilot and its confirmations, what a Member can and cannot do, and the three waiting screens you may meet."
sidebar_label: "The Console"
---

# The Console

The Console at `https://embed.usewisp.io` is where your team configures the Organization. Everything it does is also possible over the [backend API](api.md) or the [command line](cli.md).

## Screens

| Screen | What you do there |
|---|---|
| **Assistants** | Create an Assistant, and open one to change it. The list has two groups, **For site visitors** and **For people who sign in**. A green dot means that the Assistant is live on a site. See [An Assistant](#an-assistant) |
| **Sites** | Every site of the Organization: whether visitors see the Assistant, whether a back office is connected, and about how many conversations its visitors had this month. **House style** holds what all your sites share. See [Several sites](#several-sites) |
| **API keys** | See every key with its reach, state, creator and last use. Request a key, approve a request, and revoke a key. See [API keys](api-keys.md) |
| **Usage** | The Organization's monthly limit, with this month's used and remaining tokens. A chart of the tokens or estimated cost per hour, day, week or month, and a table of the tokens, cached input, dictated seconds and estimated cost per Assistant and model. When some calls ended without a usage report, the screen says how many calls the service estimated. Hours, days and weeks cover a chosen month; months cover a chosen year. For each Assistant with a budget of tokens or of concurrent Turns, a table of what all its End Users used this UTC day and month, and the Turns that run now. In **Show**, type a usage group's exact ID and press Enter to see the same for that group, and to change its own limit. **Show** also opens the **Usage group settings**: the default limit and whether a usage group is required. See [Usage and limits](usage-and-limits.md) and [Limit usage groups](usage-and-limits.md#limit-usage-groups) |
| **Members** | Invite people, approve them, and remove them. See [Members and passkeys](members.md) |
| **Enrollment key** | Add or remove passkeys, set the recovery key, and replace the enrollment key. In an Organization that you started alone, **Your key**: take your own key files. See [Lost or leaked keys](key-recovery.md) |

## An Assistant

Each tab answers one question:

| Tab | What you do there |
|---|---|
| **Instructions** | Its name, its model and what it must do. See [Assistants](assistants.md) |
| **Knowledge** | The files where it finds its answers. See [Knowledge Base](knowledge-base.md) |
| **Appearance** | For visitors of a website: its colors, its format, its welcome and its first questions |
| **Install** | How to put it on your site or in your product, and its ID. For visitors of a website, also **Turn it on** and **Pause it** |
| **Settings** | Spending limits, how long a Conversation is kept, voice and files, Client Tools and allowed addresses |

A bar at the foot of the page appears when something is not saved, and names it. **Save changes** saves it, and **Discard** gives back the saved version.

## Several sites

For whoever looks after the sites of others, such as an agency. All the sites belong to your Organization, and the people of each site work in their own back office. Every Member sees every site.

Each line of **Sites** says what visitors see. **Live**: they see the Assistant. **Team only**: it is ready, but the WordPress extension shows it to the people of the shop only, until one of them selects **Show it to my visitors**. The Console asks the shop for this, from your browser. **Paused** and **Off** are choices made in the Console.

**Sites**, then **House style**:

| Part | What it does |
|---|---|
| **Your name on each site** | Visitors read it at the foot of the Assistant, beside Wisp. It shows on all your sites as soon as you save |
| **Rules for every assistant** | One section, **House rules**, at the end of the instructions of each Assistant. New sites get it. For the existing ones, select **Write them in …**: only that section changes |
| **What a new site starts with** | The look of one of your Assistants, without its words and its pictures, in the color of each site or not, and the monthly limit of its visitors |

The monthly limit of the whole Organization still bounds all the sites together.

## Access and public access

A new Assistant asks **Who is it for?**, with one tile for each [access mode](assistants.md#choose-the-access-mode):

| Tile | Mode |
|---|---|
| **Visitors of a website** | `noBackend`: the page mints its tokens with its Browser Key, and anyone on an allowed origin can start Turns within the budgets. See [Without a backend](static-sites.md) |
| **People who sign in to your product** | `endUser`: your backend mints each Session Token, and history follows the End User ID |
| **People who sign in, one history per browser** | `browserKey`: your backend mints the tokens, and a Conversation opens only in the browser whose key created it. See [One history per browser](session-tokens.md#one-history-per-browser) |

You cannot change it later.

The Console creates a `noBackend` Assistant with public access suspended. Its **Install** tab then says what is missing before it can go live, and has **Turn it on** or **Pause it**. Each asks for a confirmation. Save or discard your changes before you turn it on: the Console turns on only the version that you reviewed, and says so when the Assistant changed since.

While public access is suspended, no page gets a new Session Token or starts a Turn. Conversations stay, and a running Turn can still be stopped. See [Suspend public access](static-sites.md#suspend-public-access).

## Good to know

- **A saved change applies at once.** The next Turn uses the saved Assistant, in running Conversations too. There are no versions and no undo. The editor saves only over the version it opened: if someone saved the Assistant since, it says so, keeps your changes, and a second **Save changes** replaces the newer version.
- **The Console never shows Conversations.** No Member can read what End Users write.
- **It does not delete an Assistant.** Use the API: `DELETE /v1/assistants/{assistantID}`.
- **Every approved Member has the same rights.** Only the right to invite and remove people differs: it belongs to the Admins of the Organization.

## The Console Copilot

The **Copilot** card at the bottom of the sidebar, or `⌘J` (`Ctrl J` on Windows and Linux), opens a chat with an assistant of Wisp in a column next to the page. Under each answer, it suggests what to ask next; when you open another page, it suggests questions for that page. While it is open, the sidebar shows icons only; on a screen of 800 pixels or wider, the button next to the logo widens or narrows the sidebar at any time. On a screen narrower than 800 pixels, the Copilot opens over the page instead, and closes with its close button, `⌘J` or Esc. It reads your Assistants, your API keys (never a secret) and this month's usage, and opens pages for you. Ask it to create an Assistant, or to change one: describe your product or paste a schema, and it writes the prompt and the Client Tools.

The Copilot never saves by itself:

- Each change comes as a card in the chat. The card starts with the list of the fields that change, then shows each field before and after it. A character that you cannot see, such as a zero-width space, shows as its code, for example `[U+200B]`. Read the card, then select **Accept** or **Refuse**. Nothing is saved before **Accept**.
- A card acts once. The card then says the result: saved, refused, or not saved and why.
- If the Assistant changed after the card was made, **Accept** saves nothing and says so. Ask the Copilot again.
- While the editor has unsaved changes, **Accept** saves nothing and says so. Save or discard your changes, then select **Accept** again.
- The Copilot cannot delete anything, and cannot touch API keys, Members, the enrollment key or the Knowledge Base.

Its tools run in your browser with your own rights, so it reads and changes only what you can. What you write and what its tools read go into a Conversation of Wisp's own Organization, and to the model through wisp-proxy, like any Conversation. See [the guarantee](guarantee.md#the-console-copilot).

## What a Member cannot do

A Member configures. A Member cannot:

- mint Session Tokens for the Organization's Assistants, or list or delete an End User's Conversations: only an API key does that;
- activate an API key or approve a Member alone: that takes the enrollment key or a passkey of the Organization.

## Waiting screens

| Screen | Why | What to do |
|---|---|---|
| **Wisp has not approved this Organization yet** | Your request waits for Wisp | Wait. See [Get Wisp's approval](organization.md#get-wisps-approval) |
| **Your access waits for approval** | You joined the Organization, and nobody approved you yet | Send the user ID that the screen shows to the holder of the enrollment key or of a passkey. See [Approve a Member](members.md#approve-a-member) |
| **Set up Wisp for** your Organization | The Console is not linked to a Wisp Organization | Create one with **Continue setup**, or select **Link it** for an Organization made with the command line. See [Members and passkeys](members.md#link-the-console-to-an-organization-made-with-the-command-line) |

**Check again** on each screen tries again.
