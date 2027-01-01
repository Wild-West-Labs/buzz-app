# Moderation

Review reports and feedback, investigate issues, and take action.

The plugin is on by default; **Settings → Plugins → Manage plugins** can turn it off.

Moderation appears in Settings when your account has staff access on the
connected relay. Only operators can manage staff, backfills and backups.

## Getting started

1. Open **Settings** while connected to the relay you administer.
2. Under **Moderation**, choose **Reports**, **Feedback**, or **Communities**. These entries appear only when the relay grants access.
3. Operators can also use **Staff** to manage relay staff. Use **Check again** to refresh your access.
4. Operators can use **Backfills** to start, pause, resume, retry and validate the relay's data backfills, and to see each one's state and progress. The relay needs the operator key in its configuration or roster; the relay owner fallback alone is not enough. If the relay does not confirm an action, **Send again** repeats it safely, and **Discard** gives it up.
5. Operators can use **Backups** to list the backups `buzz-admin backup create` made, see each one's size, versions, location and manifest, and verify one through the relay. Creating and restoring a backup run offline with the relay stopped, so the screen shows their commands to copy, for Compose and Helm, and what a restore needs first: a fresh verify, a relay on the same database schema (the Buzz version that made the backup is the safe choice), search on Postgres, and, on Helm, an empty database and bucket. The relay lists backups only when `BUZZ_BACKUP_DIR` is set on it. A verify the relay does not confirm stays held until a read of that backup shows it: **Send again** repeats it with the same request ID, and **Discard** gives it up.
