# Praise — mobile acceptance checklist

Automated browser tests cannot prove physical-device acceptance. Please run this
checklist on your Android phone and report the step number that fails.

Do not send passwords, session cookies or screenshots containing them.

1. Open `https://rhema-farm-os.vercel.app` in Chrome.
2. Sign in with your own account.
3. Open **Aquaculture** from the operations navigation.
4. Confirm the page fits the phone width without horizontal scrolling.
5. Confirm the unit cards show how many cycles are **active** and how many are
   **historical/planned**.
6. Confirm an active cycle and its cohorts are visible.
7. Open **Historical / planned cycles** on a unit that has one.
   - Confirm the cycle shows its status and end date.
   - Confirm cohorts are marked **historical balance** and **not current stock**.
8. Confirm the **Fish recorded (active cycles)** number does not include historical
   cohorts.
9. Open a cohort and confirm its label, stage, current quantity and original quantity
   are readable without zooming.
10. Record a **water/pump check**:
    - Select Yes and No for pump and power; confirm the saved record keeps the choice.
    - Select the cohort; confirm it is saved against that cohort.
11. Record a **mortality inspection** with `0` mortality; confirm it appears as
    **Inspected — zero mortality**.
12. Record a morning feeding and an evening feeding as two separate events; confirm
    both appear individually and the daily total is derived.
13. Record a **recount** as an estimate; confirm it is labelled estimated and does not
    appear as a verified count.
14. Record a **treatment** with a dose and unit; confirm the unit is shown.
15. Report an **incident**, attach a photo, then resolve it; confirm the photo is still
    visible after resolution.
16. Confirm the forms can be completed with one hand and that date/time inputs open the
    native picker.
17. Confirm an empty unit says whether it has no cycles or only historical cycles.
18. Report any slow screen, clipped button or unreadable value.

Notes:

- Use a test unit or an approved cohort for steps 10–15. Do not change real stock
  balances unless the farm owner has approved the correction.
- Unknown values must remain blank. Never enter `0` for an unknown quantity.
