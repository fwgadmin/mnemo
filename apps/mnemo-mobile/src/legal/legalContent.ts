/**
 * In-app legal copy for Mnemo Mobile (distribution / store listings).
 * Update the effective date when you change substantive terms.
 */

export const LEGAL_EFFECTIVE_DATE = 'April 9, 2026';

export const PRIVACY_EFFECTIVE_DATE = 'December 13, 2026';
export const PRIVACY_POLICY = `
Mnemo Mobile is an open-source notes app. You can write and search device notes without an account.

Notes on this device
Device notes are saved in this installation. Connecting a database does not upload them. Delete individual notes in the app. Removing the app can erase device notes, unsent changes and cached copies. Save important text elsewhere first. Your device backup settings may affect how long copies remain available.

Optional database sync
When you connect a compatible Turso or libSQL database, the app sends your token and database requests to the endpoint you choose. Those requests can include note content, titles, tags, links, workspace identifiers, searches and category preferences. Your provider receives connection information such as your IP address. Its terms and backup settings apply. Use only a database you trust.

Local storage and retention
The app stores connection details on this device, using secure storage when available and a local fallback otherwise. Synced notes, search snippets, workspace names and pending edits can be stored locally for offline use. Older offline changes that have no database address can be copied into the device notebook from Settings. They are never sent automatically.

To stop syncing, choose Forget Turso connection in Settings. This clears saved connection details in the app. Cached data and queued changes can remain on the device and pending changes can sync if you reconnect to the same database and workspace. Revoke tokens with your provider. To remove synced notes, delete them while connected and verify the changes on the server. Contact your provider about backups and retention.

Publisher and support
Mnemo does not operate a note hosting service or include publisher advertising or behavioral analytics. External links you open are subject to the destination’s privacy practices. Support requests at https://github.com/fwgadmin/mnemo/issues are public and handled through GitHub. Never include private notes, tokens, database addresses or personal details there. You can edit your own post or request removal through GitHub.

This app is not directed at children under 13. We will update this notice and its effective date when our practices change.
`.trim();

export const TERMS_OF_USE = `
By using Mnemo Mobile (“the App”), you agree to these Terms of Use.

The App is provided “as is” without warranty of any kind, express or implied. The authors and contributors are not liable for any loss of data, unauthorized access to your database credentials, or service interruption related to your use of third-party database services.

You are responsible for securing your Turso or libSQL credentials, complying with your database provider’s terms, and ensuring your use of the App complies with applicable laws.

You may not use the App solely to violate others’ rights or applicable export or sanctions rules.

These terms may be updated; the effective date in the App will be revised when they are. If you do not agree, discontinue use of the App.
`.trim();
