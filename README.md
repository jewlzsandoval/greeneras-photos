# Greeneras Photos

A job photo app for the Greeneras crew. It runs on iPhone and Android as a home-screen app (PWA).

- One project per job, with its address and GPS location
- Take photos from the big camera button. From the home screen, they go to the nearest job automatically.
- Photos taken with no signal wait on the phone and upload when you're back online
- Everyone sees every photo live, with who took it and when
- Notes, tags, drawn markup and arrows, before/after slider
- PDF photo report for each job, shared straight from the phone
- Only emails on the `members` list can see anything

## Stack

Static HTML/CSS/JS with no build step, plus Supabase for auth, Postgres and private photo storage. It can be hosted on Netlify, Cloudflare Pages or any static host.

## Setup

1. Create a Supabase project. In **SQL Editor**, paste and run `supabase/schema.sql` after putting the family's emails in the `members` insert at the bottom.
2. In **Authentication → Sign In / Providers → Email**, turn off "Confirm email". This is optional, but it lets people sign up and get straight in. The members list is what actually protects the data.
3. Copy the **Project URL** and **anon public key** from **Project Settings → API** into `config.js`.
4. Deploy this folder to Netlify or Cloudflare Pages from the GitHub repo. There's no build command, and the publish directory is `/`.
5. On each phone, open the site:
   - **iPhone:** Safari → Share → **Add to Home Screen**
   - **Android:** Chrome → **Install app**
6. Each person taps "First time? Create your account" with their listed email.

## Adding or removing people

In Supabase, open **Table Editor → members** and add or delete a row.

## Limits on the Supabase free plan

- 1 GB of photo storage, which is about 2,500 photos at the size the app saves them
- The project pauses after about a week with no activity. Open the Supabase dashboard and tap Restore if that happens.
