# Submission checklist

## 1. Deploy to Cloud Run (~10 min)

```bash
sudo snap install google-cloud-cli --classic
gcloud auth login
gcloud config set project YOUR_PROJECT_ID
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com
cd ~/Projects/promptwars
gcloud run deploy airwise --source . --region asia-south1 --allow-unauthenticated --set-env-vars GEMINI_API_KEY=YOUR_KEY
```

The last command prints the live URL (`https://airwise-xxxx.a.run.app`). Open it, tick Asthma, tap **Me**, and save a place.

## 2. Push to GitHub (~3 min)

Create an empty repo named `airwise` on github.com first, then:

```bash
cd ~/Projects/promptwars
git init && git add . && git commit -m "AirWise: urban air quality assistant"
git branch -M main
git remote add origin https://github.com/YOUR_USER/airwise.git
git push -u origin main
```

## 3. Project description (paste into the form)

**AirWise: a live air-quality map that tells families what to do, where to go, and when.**

Most air-quality apps stop at a number. AirWise turns it into decisions:

- **Live world pollution map:** an AQI gradient over a real street map, so you can see which neighbourhoods and roads are worst. Data streams in progressively, and gaps are estimated from nearby readings.
- **Advice tailored to your health:** mask (N95 vs. cloth), exercise, windows, purifier and indoor-smoke advice that changes with how bad the air is. Specific steps for asthma, COPD, heart disease, pregnancy, children, 65+ and allergies, including warning signs that mean you should see a doctor.
- **My places:** Home is set from your location and shows recommendations for your area. Work, school and gym each show a live index.
- **Cleanest-air routes:** tap a place to compare routes from where you are, ranked by the pollution you'd actually inhale (PM2.5 × time × breathing rate for walking, cycling or driving). Results are shown as cigarette-equivalents. You also get the best time to leave and precautions for that trip.
- **Hour-by-hour forecast:** finds the cleanest window of the day to go outside.
- **Gemini "Plan my day":** re-times your schedule around the forecast, your conditions and your plans, and suggests low-emission alternatives.

**Built with:** Gemini API, Google Cloud Run, Open-Meteo / Copernicus CAMS air data, OpenStreetMap routing, Leaflet.
