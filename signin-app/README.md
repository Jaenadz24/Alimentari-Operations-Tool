# Alimentari Sign-in

A tiny, separate Apps Script web app that tells the main Alimentari Inventory app which Google account
a visitor uses. Needed because Google hides personal @gmail.com addresses from the main app (it runs as the owner).

It runs as the visitor, asks only for "see your email address", and sends them to the main app with a
signed pass that expires in 5 minutes and works once. Setup steps: SETUP_GUIDE.md, section 5b.

This folder is NOT pushed with the main app (see .claspignore). Paste the two files into their own project
at script.google.com, or from this folder run `npx clasp create --type standalone --title "Alimentari Sign-in"`
then `npx clasp push` (run those inside signin-app/, never in the main folder).
