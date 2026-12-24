# Wisp Embed

An assistant that companies embed in their own web product for their signed-in End Users, or for the visitors of a site without a backend, processed only inside attested TEEs. Its terms are deliberately not the Runtime's: one Runtime is one owner, while here thousands of unrelated End Users share one service.

## Language

### Parties

**Organization**:
A company that embeds the assistant in its product.
_Avoid_: customer, tenant, client, account

**Self-service Organization**:
An Organization that a person started alone, with a small monthly token limit that Wisp has not raised yet. Until it takes its own key files, one of its passkeys is what proves who owns it.
_Avoid_: free plan, trial, unverified customer

**Member**:
A person of an Organization who signs in to the Console. Never an End User, even when the same person is both.
_Avoid_: admin, user, operator

**Operator**:
Wisp's own staff, who create Organizations and set their monthly token limit. Never a Member.
_Avoid_: admin, superuser

**End User**:
A person who talks to an Assistant, known to Wisp Embed only by an opaque ID: the one the Organization's backend gives for a person signed in to its product, or, on an Assistant in `noBackend` mode, one the service derives from the Browser Key.
_Avoid_: user, customer, merchant

**Console**:
The web application where Members configure their Organization. It never shows Conversations.
_Avoid_: dashboard, admin panel

### Configuration

**Assistant**:
One configured assistant of an Organization, one per environment: its prompt template, Client Tools, Knowledge Base, model, limits, retention and allowed origins.
_Avoid_: agent, bot, widget, environment

**Access mode**:
How an Assistant knows its End Users, set at creation and never changed: `endUser` (the Organization's backend names them), `browserKey` (the backend names them, and each Conversation also belongs to the Browser Key that created it) or `noBackend` (no backend; each Browser Key is an End User).
_Avoid_: auth mode, access type

**Public Assistant**:
An Assistant in `noBackend` mode, which any visitor of its allowed origins can use without signing in, within Assistant-wide caps that every visitor shares.
_Avoid_: anonymous assistant, guest mode

**Client Tool**:
A tool the model may call, defined on an Assistant and executed by the Organization's code in the End User's browser.
_Avoid_: action, function, server tool

**Connector**:
The code in an Organization's own back office that offers its business system to the Assistants: what they read, and the changes that a person approves.
_Avoid_: integration, bridge, plugin (the WordPress extension contains a connector)

**Starter Pack**:
Data that sets up both Assistants for one kind of business: prompts, Client Tools with their levels, look and questions.
_Avoid_: template, preset

**House Style**:
What an Organization that looks after several sites puts on each of them: its name at the foot of the widget, rules added to every Assistant, and the look and the limit that a new site starts with.
_Avoid_: white label, brand kit, agency settings

**Knowledge Base**:
An Assistant's documents, from which passages are retrieved for each user message.
_Avoid_: docs, corpus, knowledge folder

**Prompt Variable**:
A named value the Organization's backend puts into a Session Token for a declared slot of the prompt template; the only End-User-specific text trusted as instruction.
_Avoid_: dynamic variable, client variable

### Conversation

**Session Token**:
A short-lived credential for one End User and one Assistant, minted by the Organization's backend, or, on an Assistant in `noBackend` mode, by the service for the page's Browser Key.
_Avoid_: session, conversation token, JWT

**Back-Office Key**:
A signing key that a back office keeps on its server and that the enrollment key or a passkey approved for one Assistant. It signs Staff Passes and can do nothing else.
_Avoid_: API key, secret

**Staff Pass**:
A signed text that names one End User of a back office for one Assistant, for two minutes at most. The browser trades it once for a Session Token.
_Avoid_: Session Token, invitation

**Browser Key**:
A non-extractable signing key that the SDK keeps in the browser for one page origin, service and Assistant, and proves on each request. It selects a history in the `browserKey` and `noBackend` modes; it proves a browser profile, not a person or a wallet.
_Avoid_: device key, wallet key, browser session

**Usage group**:
An opaque ID the Organization's backend puts into a Session Token, so that the usage of several End Users counts together, such as the members of one account of the Organization's product. A monthly token limit can bound each group on every Assistant of the Organization.
_Avoid_: tenant, team, cabinet

**Conversation**:
One thread of messages between one End User and one Assistant. It lasts until it is deleted.
_Avoid_: session, chat, thread

**Turn**:
One request from the browser and the streamed answer to it, ending when the model has finished or needs Client Tool results.
_Avoid_: run, round

**Tool round**:
The Client Tool calls one Turn ended on, answered together by the results of the next Turn.
_Avoid_: batch; never call a Turn a round

**Contextual Update**:
Text the browser adds to a Conversation that the model reads as data and does not answer.
_Avoid_: context, background message

**Retention**:
How long a Conversation is kept after its last message before it is deleted.
_Avoid_: TTL, expiry
