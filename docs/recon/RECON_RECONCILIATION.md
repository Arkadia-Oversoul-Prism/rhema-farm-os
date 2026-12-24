# Reconstruction reconciliation

## Package identity

- Package checksum (SHA-256): `fa958ecb4e55fb97997866b25fdfaf702d0d1df181b8a1707556d4586e758653`
- Regular files in package: **13**
- Operational datasets: **9**
- Reference files (including report): **4**
- Optional files present: **0**
- Source records: **79**
- Personal-finance records redacted: **2**

The recovered zip contains 14 entries: one directory entry and 13 regular files
(12 CSVs plus `PHASE2_REPORT.md`). No 13th CSV is present. The optional
`RECON_IMPORT_SAFETY_MAP.csv` is absent and was not fabricated.

## Records by dataset and classification

| Dataset | Source file | Records | Importable | Missing info | Unsupported | Conflict | Reference | Non-operational |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| batches | RECON_01_batches_hatch_cycles.csv | 10 | 3 | 2 | 2 | 2 | 0 | 1 |
| events | RECON_02_farm_operational_events.csv | 9 | 0 | 1 | 0 | 0 | 5 | 3 |
| infrastructure | RECON_03_pond_infrastructure_inventory.csv | 11 | 0 | 7 | 0 | 0 | 4 | 0 |
| water_quality | RECON_04_water_quality_observations.csv | 5 | 1 | 2 | 1 | 0 | 0 | 1 |
| feeding | RECON_05_feeding_records.csv | 10 | 0 | 5 | 2 | 0 | 0 | 3 |
| mortality_health | RECON_06_mortality_health_incidents.csv | 11 | 0 | 8 | 1 | 1 | 0 | 1 |
| treatments | RECON_07_treatments_interventions.csv | 14 | 0 | 11 | 0 | 0 | 0 | 3 |
| expenditure | RECON_08_feed_purchases_expenditure.csv | 5 | 0 | 2 | 0 | 0 | 1 | 2 |
| sales | RECON_09_harvests_and_sales.csv | 4 | 0 | 1 | 0 | 1 | 1 | 1 |
| **Total** | | **79** | 4 | 39 | 6 | 4 | 11 | 15 |

## Records by classification

| Classification | Count |
|---|---:|
| IMPORTABLE_AFTER_CONFIRMATION | 4 |
| REQUIRES_MISSING_INFORMATION | 39 |
| UNSUPPORTED_BY_CURRENT_SCHEMA | 6 |
| CONFLICT_REQUIRES_HUMAN_REVIEW | 4 |
| REFERENCE_ONLY | 11 |
| NOT_AN_OPERATIONAL_FACT | 15 |
| **Total** | **79** |

## File inventory

| File | Bytes | SHA-256 |
|---|---:|---|
| PHASE2_REPORT.md | 5016 | `f45782177d288bbfa55ca5359a5808dfe40091b4b3a296e218f6199867eb5c81` |
| RECON_01_batches_hatch_cycles.csv | 3015 | `64e2b250992d0b0c1c1a63a798912a18938cea1b0712b3f2179d15ff4b5fb735` |
| RECON_02_farm_operational_events.csv | 2679 | `b20b29e2bcb6e94079355d5c06e93b470050f33719b24fe60ef9320e509e15fc` |
| RECON_03_pond_infrastructure_inventory.csv | 3404 | `4ff99e953b73b2c17954379359c1b7eb1f3ecf957e263b41c0151bc074d2ce43` |
| RECON_04_water_quality_observations.csv | 1756 | `d1a85fdc5986133018f2bad6c7fd5a074741dadba1f4064f9157a92b944c82db` |
| RECON_05_feeding_records.csv | 2686 | `5646979eea5b52739ebe7a7664c74c6219085fc45fe2bcc7f78f5c1ac64524ef` |
| RECON_06_mortality_health_incidents.csv | 3406 | `a6e8e7b9775afadcd63ba7a4ec771379d3b5ef4d2eb5a7b32a1435e43fd281f1` |
| RECON_07_treatments_interventions.csv | 3889 | `a804443935b9a499db52a7fb3fbc2868d7310a61b3a797aa6fe065b2197b2ead` |
| RECON_08_feed_purchases_expenditure.csv | 1741 | `834d2e0b32b6ff42b7e9d954a6a89ad7365113038e6b6013970a315753d97eeb` |
| RECON_09_harvests_and_sales.csv | 1306 | `89265ce97e5e0d5b6dd8e3017d773368e232a61430698ff6545888e61658923c` |
| RECON_10_reconciliation_register.csv | 3743 | `75f3d114fe4b4d5d5ed16b25d1ddbbb478cef258e516e7fb792bf6ba02fe3cc6` |
| RECON_11_relationship_map.csv | 1248 | `5fec146b48e481e6888d4377f34e504a10ba8b251fbf1142ceea941932034ea4` |
| RECON_12_data_dictionary.csv | 3099 | `527e627d220242fbc0f39a11755eec5c3eb476a897bbd1768daff04f746a6b80` |

## Interpretation rules

- Unknown is not zero.
- Estimated is not verified.
- Suspected disease is not a confirmed diagnosis.
- Missing dates, units and quantities remain missing.
- Conflicting names and dates remain visible.
- No pond assignment, fish count, treatment dose or stock balance was inferred.
- Reconstructed facts, user claims, photographs, calculations, recommendations and unknowns
  remain distinct through `source_class` and the row register.
- No record is promoted automatically. Promotion is a future human-controlled workflow.

## Row-level register

See `RECON_ROW_REGISTER.csv` for all 79 records, including source
file, data row, physical line, source-row hash, original source values, provenance,
confidence, reconciliation status, missing information, conflicts, related hatch/pond
references and promotion eligibility.
