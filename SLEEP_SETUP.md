# Show Fitbit sleep on the Health page

You do this once. It needs the Google account your Fitbit uses, and your Vercel account.

## 1. Check your Fitbit account

Open the Google Health app (it replaced the Fitbit app) on your phone and make sure you can see your sleep there. It must be signed in with a personal Google account. Work or school accounts don't work.

## 2. Create the Google connection

1. Go to <https://console.cloud.google.com/> and create a project. Any name is fine.
2. Turn on the **Google Health API**: <https://console.cloud.google.com/apis/library/health.googleapis.com>
3. Open <https://console.cloud.google.com/auth/overview> and choose **Get started**. Enter an app name and your email, and pick **External** as the audience.
   Then open **Branding** and fill in the following, or Google won't let you publish. Leave the logo and terms of service empty.
   - Application home page: `https://calorietracking-zeta.vercel.app`
   - Application privacy policy link: `https://calorietracking-zeta.vercel.app/privacy.html`
   - Authorized domains: `calorietracking-zeta.vercel.app`
   - Developer contact information: your own email address
4. Open **Data Access**, choose **Add or remove scopes**, and add only this one:
   `https://www.googleapis.com/auth/googlehealth.sleep.readonly`
5. Open **Audience** and add your own Google address under **Test users**.
6. Still in **Audience**, choose **Publish app**. If you leave it in "Testing", Google disconnects you every 7 days. You don't need to submit it for verification for your own use.
7. Open **Clients**, choose **Create client**, then **Web application**. Under **Authorized redirect URIs** add exactly:
   `https://calorietracking-zeta.vercel.app/api/google/callback`
8. Keep the **Client ID** and **Client secret** it shows you.

## 3. Add them to Vercel

1. In Vercel, open this project, then **Settings**, **Environments** and **Production**. Find **Environment Variables** and add two, both of type **Secret**:
   - Key `GOOGLE_CLIENT_ID`, with your Client ID as the value
   - Key `GOOGLE_CLIENT_SECRET`, with your Client secret as the value
2. Press **Save**.
3. Go back to the project's main menu (the arrow next to "Settings"), open **Deployments**, and choose **Redeploy** from the **⋯** menu on the newest one. Pushing any change to `main` also works.

Never put the client secret in this repository. It is public.

## 4. Connect

1. Open the Health page in Chrome (not the Android app) and tap **Connect Google Health**.
2. Google may warn that it hasn't verified the app. That's your own app: choose **Advanced**, then continue.
3. For the Android app, tap **Connect another device** in Chrome, copy the code, and paste it into the Health page in the app within 10 minutes. The code gives access to your sleep data, so don't share it.

## Where the data goes

Your Google sign-in is stored encrypted in a cookie in each browser you connect. Sleep data is fetched when you open the page and is not saved to Supabase, so other visitors to the site can't see it.
