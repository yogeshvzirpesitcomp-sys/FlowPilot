# How to run this project

FlowPilot audits live websites and suggests what to improve. These steps run the whole project
(database, backend and frontend) on your own computer. No API keys or accounts are needed.

## 1. Install these first

- **Node.js 22.12 or newer:** <https://nodejs.org> (check with `node -v`)
- **Git:** <https://git-scm.com> (not needed if you download the ZIP)

You do not need to install MongoDB. The project downloads its own copy.

## 2. Get the code

```bash
git clone https://github.com/yogeshvzirpesitcomp-sys/FlowPilot.git
cd FlowPilot
```

Or click **Code > Download ZIP** on GitHub, extract it, and open a terminal in that folder.

## 3. Install the packages

```bash
npm install
```

## 4. Start the project

```bash
npm run dev
```

Keep this terminal open. The first start downloads MongoDB (about 90 MB), so it takes longer.
Wait until you see `API listening`.

## 5. Create the test accounts (first time only)

Open a **second terminal** in the same folder:

```bash
npm run seed
```

## 6. Open the app

Go to <http://localhost:3000> and log in:

| Account | Email | Password |
|---|---|---|
| User | `demo@flowpilot.dev` | `demo-local-123` |
| Admin | `admin@flowpilot.dev` | `admin-local-123` |

## 7. Try it

1. Open **Billing** and click **Upgrade to Pro**.
2. Keep the test card `4242 4242 4242 4242` selected and click **Pay**. No real money is used.
3. Open **Websites**, click **Add website** and enter a real site, such as `python.org`.
4. Click the website. The score and suggestions appear by themselves, usually within a minute.

Log in as the admin to see the list of users and disable an account.

## Stop the project

Press `Ctrl + C` in the first terminal. Your data is kept for next time.

## Common problems

| Problem | Solution |
|---|---|
| Port 3000 or 4000 is already in use | Close the other program or the other copy of this project, then start again. |
| Login says the email or password is incorrect | Run `npm run seed` (step 5) while the project is running. |
| An audit fails because of `robots.txt` | That site does not allow crawlers (Facebook, for example). Try another website. |
| The password reset email does not arrive | Emails are printed in the first terminal instead of being sent. |

## Optional: real AI suggestions

Without a key, suggestions come from built-in rules. To use a free AI model:

1. Create a free key at <https://openrouter.ai/keys>.
2. Copy `backend/.env.example` to `backend/.env`.
3. Put your key after `AI_API_KEY=` in `backend/.env`. Never upload this file.
4. Stop the project and run `npm run dev` again.

More details, including Stripe and deployment, are in [README.md](README.md).
