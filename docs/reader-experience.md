# Reader and administrator experience

First-time visitors see a choice of sign-in, account creation, or guest access. Guest entry is remembered on the device. Shared `/story?id=...` links remain directly readable. Once signed in, readers accept the current Terms before using account features, then can save topics or skip. The version, acceptance timestamp, and onboarding completion live with the reader account in MongoDB. Existing topics count as completed onboarding.

Personal queries include the reader UID. Authentication transitions cancel pending queries and clear browser query data, and the reader interface remounts when the account changes. Sign-out removes the browser notification subscription and resets the session interface.

The account menu shows **Admin dashboard** only when `/api/v1/me/capabilities` reports an administrator. Both `/api/v1/me/admin` and `POST /api/v1/refresh` check the verified UID against `REFRESH_ADMIN_UIDS`. An empty list disables manual pipeline runs. Ordinary readers can check for published stories with **Refresh**, with **R**, or by pulling down at the top of the feed. The **New stories available** notice appears when the current feed receives newer stories. It leaves the reader in place until they choose to view the new feed.

The browse feed displays the full brief. Headlines open the article reader, which has linked publisher attribution, Save, Share, Watch, Try it, and Ask. Readers move between stories with Previous and Next, the up and down arrow keys, or a vertical swipe at the edge of the article. Returning to the browse feed restores the category and scroll position. Signed-in readers get a read marker and History entry once they spend time on a story. Saved and history copies remain readable after the original story expires.

Story sharing uses the native browser share sheet where supported, the clipboard otherwise, and a visible link if clipboard access fails. Public links to expired stories display an unavailable message.

Watch offers speeds from 0.25× to 2×, a position slider, and five-second seek buttons. Left and Right move five seconds while Watch is open. Narration resumes near the selected word, and captions continue if the browser voice stalls.

Appearance follows the system by default and can be changed for the device. The daily digest has one account schedule and separate notification controls per device.

The manifest enables a standalone browser installation. Profile includes an install button and browser-specific instructions. Production registers the service worker; install prompts require HTTPS and browser eligibility. iPhone uses Safari's Add to Home Screen flow. This is a responsive web application, not an App Store or Play Store native package. Offline reading is not implemented.

Set the Firebase build settings and API settings before deployment. Test real sign-in, native sharing, push delivery and installation on physical Android/iPhone devices; automated Chromium emulation cannot establish those platform behaviors.
