# Setting Up Firebase Admin Service Account Credentials on Render

Render runs outside Google Cloud, so it does not have access to the GCE Metadata Server (`169.254.169.254`). Calling Firebase Admin APIs such as `getUser(uid)` without explicit service account credentials causes `MetadataLookupWarning: ETIMEDOUT, ENOTFOUND` and `"Could not load the default credentials"`.

This guide walks through generating a Firebase Service Account JSON key file and mounting it securely on Render using **Render Secret Files** (never committed to Git).

---

## Step 1: Generate the Service Account JSON Key in Firebase

1. Open the [Firebase Console](https://console.firebase.google.com/) and select your production project (`complaint-management-sys-657a3`).
2. Click the gear icon next to **Project Overview** and open **Project settings**.
3. Switch to the **Service accounts** tab.
4. Ensure **Firebase Admin SDK** is selected with **Node.js**.
5. Click **Generate new private key**, then confirm **Generate key**.
6. A JSON file (e.g., `complaint-management-sys-657a3-firebase-adminsdk-xxxxx.json`) will download to your computer.

> **Security Warning:** Never commit this JSON file to Git or paste it into public chats/issues. It grants administrative access to your Firebase project.

---

## Step 2: Upload the JSON Key as a Render Secret File (Recommended)

Render mounts Secret Files directly into `/etc/secrets/<filename>` at runtime without exposing them in Git or build logs.

1. Open the [Render Dashboard](https://dashboard.render.com/) and select your backend Web Service (`cms-isij`).
2. In the left sidebar, click **Environment**.
3. Scroll down to the **Secret Files** section and click **Add Secret File**.
4. Configure the Secret File:
   - **Filename:** `firebase-service-account.json`
   - **Contents:** Open the downloaded `.json` key file in a plain-text editor, copy the entire JSON object (`{ ... }`), and paste it into the Contents box.
5. Click **Save Changes**.

Render automatically mounts this file at:

```text
/etc/secrets/firebase-service-account.json
```

---

## Step 3: Set Environment Variables on Render

In the same **Environment** tab of your Render Web Service, add (or verify) the following environment variables:

| Key | Value |
| --- | --- |
| `FIREBASE_SERVICE_ACCOUNT_PATH` | `/etc/secrets/firebase-service-account.json` |
| `FIREBASE_PROJECT_ID` | `complaint-management-sys-657a3` |

*(Optional)* You can also set `GOOGLE_APPLICATION_CREDENTIALS=/etc/secrets/firebase-service-account.json`; the server checks `FIREBASE_SERVICE_ACCOUNT_PATH` first, then `GOOGLE_APPLICATION_CREDENTIALS`, and also auto-detects `/etc/secrets/firebase-service-account.json` if present.

Click **Save, rebuild, and deploy** (or trigger a manual deploy after pushing the updated server code).

---

## Alternative Option: Using an Environment Variable Instead of a Secret File

If you prefer not to use Render Secret Files, you can supply the key via an environment variable:

1. Encode the JSON file to single-line Base64 (recommended to avoid newline escaping issues):
   - **macOS / Linux:**
     ```bash
     base64 -w 0 path/to/your-firebase-adminsdk.json
     ```
     *(On macOS, omit `-w 0`: `base64 -i path/to/your-firebase-adminsdk.json | tr -d '\n'`)*
   - **Windows (PowerShell):**
     ```powershell
     [Convert]::ToBase64String([IO.File]::ReadAllBytes("path\to\your-firebase-adminsdk.json"))
     ```
2. In Render → **Environment** → **Environment Variables**, add:
   - **Key:** `FIREBASE_SERVICE_ACCOUNT_JSON`
   - **Value:** *(paste the single-line Base64 string or minified JSON)*
3. Save and redeploy.

---

## Step 4: Verify in Render Logs

After Render finishes deploying, open the **Logs** tab on your service and confirm you see:

```text
[FirebaseAdmin] Initialized with service account credentials (source: file, project: complaint-management-sys-657a3)
```

*(If you uploaded the Secret File without setting `FIREBASE_SERVICE_ACCOUNT_PATH`, it will show `source: render-secret-file`.)*

Then test Google sign-in from your frontend (`https://complaintsync.vercel.app`):
- `MetadataLookupWarning: ETIMEDOUT, ENOTFOUND` and `"Could not load the default credentials"` will no longer occur.
- Both token verification (`verifyIdToken`) and Admin user record lookups (`getUser`) authenticate directly using the mounted service account credentials.

---

## Local Development Setup

To test with the same key file locally:

1. Save the downloaded key file locally as `firebase-service-account.json` in the project root (this filename is already ignored by `.gitignore`).
2. Add to your local `.env` file (never `.env.example`):
   ```env
   FIREBASE_PROJECT_ID=complaint-management-sys-657a3
   FIREBASE_SERVICE_ACCOUNT_PATH=./firebase-service-account.json
   ```
3. Restart your local server and verify the `[FirebaseAdmin] Initialized with service account credentials` log line.

---

## Key Rotation & Troubleshooting

- **If a key is ever leaked or committed:** Immediately delete it in **Google Cloud Console → IAM & Admin → Service Accounts → Keys**, generate a new key, and replace the Render Secret File.
- **Warning: `FIREBASE_SERVICE_ACCOUNT_PATH points to an unreadable or missing file`:** Double-check that the Render Secret Filename is spelled exactly `firebase-service-account.json` (no extra spaces or `.txt` extension) and the env var is `/etc/secrets/firebase-service-account.json`.
- **Warning: `does not contain a valid Firebase service account JSON`:** Ensure you pasted the entire JSON file verbatim starting with `{` and ending with `}`, including `project_id`, `client_email`, and `private_key`.
