# Historical reconstruction import mapping

Generated from the Phase 2 reconstruction package. The row-level register contains the
original source values for every non-redacted record; the two personal-finance records
are redacted before the register is written.

- Package checksum (SHA-256): `fa958ecb4e55fb97997866b25fdfaf702d0d1df181b8a1707556d4586e758653`
- Zip entries: **14** (one directory entry plus 13 regular files)
- Regular files: **13** (12 CSVs plus `PHASE2_REPORT.md`)
- Datasets: **9**
- Reference files: **4**
- Records: **79**
- Unique reconstruction IDs: **79**
- Operational records eligible for immediate import: **0**
- Records eligible for the historical reconstruction archive: **79**
- Records with personal financial details redacted: **2**

## Classification counts

| Classification | Count |
|---|---:|
| `CONFLICT_REQUIRES_HUMAN_REVIEW` | 4 |
| `IMPORTABLE_AFTER_CONFIRMATION` | 4 |
| `NOT_AN_OPERATIONAL_FACT` | 15 |
| `REFERENCE_ONLY` | 11 |
| `REQUIRES_MISSING_INFORMATION` | 39 |
| `UNSUPPORTED_BY_CURRENT_SCHEMA` | 6 |

## Dataset counts

| Dataset | Count |
|---|---:|
| batches | 10 |
| events | 9 |
| expenditure | 5 |
| feeding | 10 |
| infrastructure | 11 |
| mortality_health | 11 |
| sales | 4 |
| treatments | 14 |
| water_quality | 5 |

## Source files

| File | Bytes | SHA-256 |
|---|---:|---|
| `PHASE2_REPORT.md` | 5016 | `f45782177d288bbfa55ca5359a5808dfe40091b4b3a296e218f6199867eb5c81` |
| `RECON_01_batches_hatch_cycles.csv` | 3015 | `64e2b250992d0b0c1c1a63a798912a18938cea1b0712b3f2179d15ff4b5fb735` |
| `RECON_02_farm_operational_events.csv` | 2679 | `b20b29e2bcb6e94079355d5c06e93b470050f33719b24fe60ef9320e509e15fc` |
| `RECON_03_pond_infrastructure_inventory.csv` | 3404 | `4ff99e953b73b2c17954379359c1b7eb1f3ecf957e263b41c0151bc074d2ce43` |
| `RECON_04_water_quality_observations.csv` | 1756 | `d1a85fdc5986133018f2bad6c7fd5a074741dadba1f4064f9157a92b944c82db` |
| `RECON_05_feeding_records.csv` | 2686 | `5646979eea5b52739ebe7a7664c74c6219085fc45fe2bcc7f78f5c1ac64524ef` |
| `RECON_06_mortality_health_incidents.csv` | 3406 | `a6e8e7b9775afadcd63ba7a4ec771379d3b5ef4d2eb5a7b32a1435e43fd281f1` |
| `RECON_07_treatments_interventions.csv` | 3889 | `a804443935b9a499db52a7fb3fbc2868d7310a61b3a797aa6fe065b2197b2ead` |
| `RECON_08_feed_purchases_expenditure.csv` | 1741 | `834d2e0b32b6ff42b7e9d954a6a89ad7365113038e6b6013970a315753d97eeb` |
| `RECON_09_harvests_and_sales.csv` | 1306 | `89265ce97e5e0d5b6dd8e3017d773368e232a61430698ff6545888e61658923c` |
| `RECON_10_reconciliation_register.csv` | 3743 | `75f3d114fe4b4d5d5ed16b25d1ddbbb478cef258e516e7fb792bf6ba02fe3cc6` |
| `RECON_11_relationship_map.csv` | 1248 | `5fec146b48e481e6888d4377f34e504a10ba8b251fbf1142ceea941932034ea4` |
| `RECON_12_data_dictionary.csv` | 3099 | `527e627d220242fbc0f39a11755eec5c3eb476a897bbd1768daff04f746a6b80` |

## Import decision

All 79 records are reconstructions, not originals. No record has a
confirmed aquaculture unit, pond, cycle or cohort, and several records have range
quantities, unknown units, missing doses or conflicting values. The package is therefore
**not imported into operational tables**. It is archived in
`HistoricalReconstructionRecord` with provenance, confidence, reconciliation status,
missing fields and conflicts preserved. Personal loan and financing details are redacted
before storage; they are not returned by the archive API or the operator UI.

`IMPORTABLE_AFTER_CONFIRMATION` means the record has a precise date and a concrete event
or value, and only its operational linkage needs a human decision before promotion. It
does not mean the record is current stock or a verified operational fact.

## Required human decisions before any promotion

1. Confirm the unit and pond for each batch and event.
2. Supply initial fry counts for hatch 1.6 and hatch 1.7.
3. Supply treatment doses, concentrations, routes and durations.
4. Supply feed bag sizes, purchase amounts, sale prices and buyers.
5. Resolve the preserved conflicts in `RECON_IMPORT_EXCEPTIONS.csv`.
6. Name the authorized approver and the promotion policy.

## Import path

The governed path is: preview (authorized operations user) → approve (ADMIN) → execute
(ADMIN). Preview creates a batch and staging items only. Execution creates archive rows
only; it never writes to `FishCohort`, `MortalityRecord`, `AquacultureObservation`,
`AquacultureFeedingEvent`, `AquacultureTreatment` or `AquacultureIncident`.
