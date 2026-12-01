# Phase 12A/B — final deployment plan (2026-11-28)

## Verified baseline

- Central production workbook: `1vUHUa2_DEQAmbilMDnWbV7g2RbQvPWHvvp3fwdDhbRg`.
- Central bank register: 71 unique LHV transactions (27 posted, 44 awaiting assignment).
- Registered active project workbooks: G01, L01, K01, O01, K02 and L02. All six integration switches remain `EI`.
- Global production posting and project synchronization remain disabled.
- O01 EUR 44 protection and the single ALLPRINT posting/synchronization remain unchanged.
- Isolated E2E workbook: `1ZrXmrmgcB1G7QYsiNRqJrOSzHTE9lvTuebpaS-lucJE`.
- Isolated E2E Apps Script: `1sqhO7FpyXDDzgqdvA1wkyEw2bS-G-1d1oQh573ufnecZmZWf8MigsEht`.

## Controlled cutover sequence

1. Owner reviews category A first, then B and F, and supplies missing evidence for category C. Decisions are recorded only in the production review interface after separate authorization.
2. Create a fresh recoverable backup of the central workbook and each project workbook immediately before deployment.
3. Deploy the already tested code to the existing bound production Apps Script without changing flags or triggers.
4. Run read-only preflight: workbook IDs, schemas, stable transaction IDs, document links, budget/funding IDs, lock/version state, O01 EUR 44 guard, ALLPRINT duplicate guard.
5. Run central LHV import in dry-run/read-only mode against all five cumulative CSV files. Expected identity result: 71 unique transactions and zero duplicates on the second run.
6. Enable only the central importer for a supervised pilot. Keep production posting and project synchronization globally disabled.
7. After human approval, enable one project integration at a time and verify: one central posting, one project sync record, balanced journal, audit trail, idempotent second execution.
8. Only after all six projects pass, disable legacy project-level LHV import triggers/configuration one workbook at a time. Preserve each project's `LHV register` as a synchronization target and audit history; do not delete it.
9. After cutover, the owner uploads each LHV CSV once to the shared central folder, reviews suggestions centrally, and approved operations synchronize to the registered project.

## Legacy per-project LHV mechanisms

Project metadata confirms LHV-related tabs in all current architectures: G01 has `LHV_GALA`; O01 has `LHV kontroll` and hidden `LHV_O01`; L01/K01/K02/L02 have `LHV kontroll`, hidden `LHV register`, and technical LHV sheets. These tabs alone do not prove an active import trigger, so disabling must be based on trigger/configuration inventory, not tab deletion.

Safe retirement procedure:

1. Inventory each bound Apps Script trigger, menu command, configuration flag and folder source.
2. Map every legacy importer to its project and record the last stable transaction ID/time.
3. Confirm the central importer has processed the same historical range idempotently.
4. Disable the legacy trigger or import flag (do not delete code or registers).
5. Re-run central import and verify zero new duplicates and unchanged project totals.
6. Keep a rollback note that identifies the disabled trigger/configuration and the pre-cutover backup.

## E01 Erasmus

E01 exists in `PROJEKTID` as `PLANEERIMISEL`, with funding still to be clarified and no expected receipt. It is not present in `INTEGRATSIOONID`, and no verified E01 project workbook was found. E01 is therefore not required for the current six-project cutover. Connect it later only after the owner supplies a canonical project workbook, registered finance/document folders, budget/funding mappings and confirms that E01 has live financial activity.

## Owner actions

1. Review the Estonian confirmation queue and add comments/evidence, prioritizing A, then B/F, then C.
2. Supply the 15 still-missing documents, the correct EUR 350 Youth Hub document, and the 12 non-invoice accounting bases (funding decisions/contracts/payment notices, refund evidence and Fienta verification pair).
3. Confirm the canonical E01 workbook and folders when the project becomes financially active.
4. Give separate written authorization for production deployment and, later, for enabling posting/synchronization.
5. After supervised validation, approve retirement of each legacy per-project LHV importer.

## Daily workflow (ET)

1. Laadi uus LHV CSV üks kord keskse raamatupidamise ühiskausta.
2. Käivita keskne LHV import ja vaata impordi kokkuvõtet.
3. Ava `KINNITAMISE_JÄRJEKORD` / keskne kontrollvaade.
4. Kontrolli dokumenti, projekti, eelarverida ja rahastusallikat.
5. Kinnita ainult tõendatud ettepanekud; ebaselged jäta ootele ja lisa märkus.
6. Pärast kinnitamist kontrolli sünkroonimise staatust ja veergu/auditit; ära impordi sama CSV-d projektitabelites uuesti.

