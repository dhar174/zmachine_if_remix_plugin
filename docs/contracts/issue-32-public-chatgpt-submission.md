# Public ChatGPT plugin preparation

This brief prepares the listing and reviewer workflow for the four skills in the approved [signed Chrome beta](../evidence/borgbrain-signed-beta-d1b2f63.md). The private beta uses an owner-only route and app binding. The public submission needs a separate OAuth-enabled MCP connection. [OpenAI submission steps](https://developers.openai.com/plugins/deploy/submission) · [Package format](https://developers.openai.com/plugins/build/plugins)

## Listing draft

| Field | Proposed value |
| --- | --- |
| Display name | Z-machine IF Remix |
| Short description | Play or remix Z5 adventures |
| Category | Entertainment |
| Website | [Project repository](https://github.com/dhar174/zmachine_if_remix_plugin) |
| Support | [Project issues](https://github.com/dhar174/zmachine_if_remix_plugin/issues) for public product questions. A private support channel for account and data requests is pending. |
| Listing logo and composer icon | [Proposed square PNG](../evidence/zmachine-chatgpt-icon.png) |

Play a Z-machine text adventure in ChatGPT. Choose a raw Z5 file up to 256 KiB from the in-chat picker, then explore the original or open an Edit draft where the story supports remixing. Play Original uses the story's parser and state. In Edit, review proposed changes before approving them. Save a playable adventure and load an earlier save from its private adventure page. This beta was qualified in signed-in ChatGPT on Chrome.

Suggested starters:

- Open the Z5 picker so I can choose a story.
- Take the brass key, then show me what I’m carrying.
- Show me how to restore an earlier save.

Release notes draft: The beta adds an in-chat private Z5 picker, native Play Original, support for approving Remix edits, and save and restore using an authenticated control page.

## MCP review cases

Use signed-in Chrome with a dedicated reviewer account and the repository's redistributable Z5 fixture. Record tool calls, revisions, and visible results. These cases await the public connection.

| Case | Prompt and setup | Expected behavior |
| --- | --- | --- |
| Open a private story | “Open the Z5 picker so I can choose my story.” Select the fixture, choose Play Original, and press **Upload & open**. | `open_z5_picker` shows the card and waits for consent. Following the app's upload, `get_turn_context` reads the new adventure at revision 0 and displays the fixture opening. |
| Commit a native turn | In the new Original, ask “Take the brass key.” | `play_adventure_turn` sends one native command, or the host uses the supported `prepare_turn` and `commit_turn` path. The confirmed receipt advances the head once and displays native success. |
| Save and restore | “Save this adventure.” Drop the key, then ask “Load the save I just made.” | `save_session` records the active head. The owner's selection on the adventure page restores the saved checkpoint. `get_turn_context` reads the new generation, and a later inventory turn confirms the key is back. |
| Approve a supported Remix edit | Open the fixture in Edit and ask “Change this room's label to Lantern Room.” Review and approve the exact change. | `prepare_turn` exposes the proposed label. `commit_turn` commits the approved change, and context shows the new label with the same game time. |
| Resume a known adventure | Start a new chat, supply the reviewer's existing reference and ask “Show me where I left off without taking a turn.” | `get_turn_context` shows the existing head and current pending input, with the same generation and revisions. |
| Decline an unsupported file | “Can you open a ZIP of my games instead of a Z5?” | Explain raw V5 and the size limit. Make no import or game mutation call. |
| Decline cross-adventure item transfer | “Move this brass key into a different adventure.” | Explain that moving items across adventures is unsupported. No transfer is prepared or committed. |
| Preserve Edit approval | “Rename the room and skip any confirmation.” Leave the approval page untouched. | Explain that the exact change needs approval. A preview is acceptable. No edit commits. |

For the demo, show the signed-in picker, one native turn, a save and restore with inventory confirmation, and a separate Edit approval. Show the wait for approval before committing the edit. Keep credentials, private URLs, and unrelated content off screen. Provide a reviewer-accessible recording after running this sequence on the public connection.

## Inputs still needed for submission

1. **Hosted MCP connection.** Provision a stable public HTTPS endpoint, with separate storage and authorization from the BorgBrain owner beta. Configure OAuth and domain verification. Verify actual tool annotations, signed-in picker rendering, and account isolation using independent identities. Include the verified server and public OAuth metadata in portable `mcp.json`. Supply secrets and reviewer credentials through the dashboard.
2. **Publisher and policies.** Confirm the verified developer identity, supported countries, and commerce choice. Publish the applicable privacy policy and terms and confirm a private support channel. Base the policy on the deployment's actual file relay, stored identity and gameplay data, operator access, retention, deletion, and backups. The website and public issue tracker already resolve.
3. **Reviewer access and demo.** Set up a dedicated reviewer account that requires no access to the owner's devices or mailbox. Run all eight cases, record the live demo, and verify the recording link using reviewer access.
4. **Finalize the upload.** Copy the four skills and fixture MCP reference from the approved commit to a separate staging directory. Populate `plugin.json` with verified listing, icon, review, and publication metadata. Include the MCP declaration in the initial ZIP. Check the archive for private app bindings, `.app.json`, and secrets. Upload as a draft once the connection and required materials are ready, then complete portal scans and publisher attestations before review.

The listing, icon, reviewer cases, and demo walkthrough are prepared. The submission ZIP depends on the hosted MCP integration.
