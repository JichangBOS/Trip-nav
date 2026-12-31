# Trip-nav

Junction-by-junction trail navigation for iPhone, made for routes from James's trail planner.

Open <https://jichangbos.github.io/Trip-nav/> in Safari, then Share → **Add to Home Screen**.

## Make a route file (on the PC)

```
cd C:\Temp-Z\Development\Trail-Planning-20261113\engine
py tools\navpack.py <plan> <route id> [lot option]
py tools\navpack.py Medfield-Charles-River L2
```

It writes `<plan>-<route>.tnav.json` next to the planner page in the run folder.
Send that file to the phone (AirDrop, email, iCloud Drive) and save it to Files.

## On the phone

1. **Open route file** → pick the `.tnav.json`. The route is stored on the phone; no internet is needed after this.
2. Preview: the map, the junction list and the daylight check. **OK — build navigation**.
   A route reached by driving in on a park road starts at the park entrance: drive in, pull off, walk, drive out, on one map (orange = drive, green = walk).
3. At the lot, or at the park entrance, press **Start** (this also allows speech). Keep the app in front; press **Pocket lock**, phone in pocket.
4. At every junction, including "go straight" ones: a heads-up about 70 m before (250 m while driving), the instruction at the junction with a drawing (blue = the way you came, green = the way to go), and a "Good, on …" after.
5. Off route (more than 35 m away): spoken distance and direction back to the route, repeated every 30 s.
   If you explore and come back to the route, guidance continues in the direction you go. Tap the junction drawing to fold it away.
6. Daylight: a warning when the estimated finish is less than 20 minutes before sunset.
7. The walk is recorded; **Share GPX** on the home screen.

Hold the 🔓 button 1.5 s to leave the pocket lock.

Notes: the screen must stay on (iPhone stops GPS and speech for web apps when the screen locks).
If Safari refuses to keep it awake, set Settings → Display → Auto-Lock to Never for the walk.
