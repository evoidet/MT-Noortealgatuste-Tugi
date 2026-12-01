import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { financialMembers } from "./staff-identities.js";
const conflict = () =>
  Object.assign(new Error("Dokument on muutunud. Laadige see uuesti."), {
    status: 409,
  });
const clean = (row) => {
  if (!row) return null;
  const { pdf, docx, ...rest } = row;
  return { ...rest, has_pdf: rest.has_pdf ?? Boolean(pdf), has_docx: rest.has_docx ?? Boolean(docx) };
};
const metadataColumns = `id,kind,number,status,data,issuer,creator_id,created_at,updated_at,version,
  correction_of,confirmed_at,confirmed_by,confirmation_delivery_status,finalized_from_version,
  adopted_download_id,(pdf IS NOT NULL) AS has_pdf,(docx IS NOT NULL) AS has_docx`;
export function financialRepository(pool, transaction) {
  async function history(client, row, actor, action) {
    await client.query(
      "INSERT INTO financial_history(document_id,actor_id,action,snapshot) VALUES($1,$2,$3,$4)",
      [row.id, actor, action, JSON.stringify(clean(row))],
    );
  }
  return {
    async getFinancialSettings() {
      return (await pool.query('SELECT version,config FROM financial_settings WHERE singleton')).rows[0] ?? null;
    },
    async updateFinancialSettings({ version, config, actor }) {
      const values = [version, JSON.stringify(config), actor];
      const result = version === 0
        ? await pool.query(`INSERT INTO financial_settings(version,config,updated_by)
          VALUES($1+1,$2,$3) ON CONFLICT DO NOTHING RETURNING version,config`, values)
        : await pool.query(`UPDATE financial_settings SET version=version+1,config=$2,updated_by=$3,updated_at=NOW()
          WHERE singleton AND version=$1 RETURNING version,config`, values);
      if (!result.rows.length)
        throw Object.assign(new Error('Dokumendiseaded on muutunud. Laadige need uuesti.'), { status: 409 });
      return result.rows[0];
    },
    async grantVerifiedFinancialAccess(user) {
      if (!user.googleSubjectId || !financialMembers.includes(user.email))
        return;
      await pool.query(
        "INSERT INTO financial_access(user_id) VALUES($1) ON CONFLICT DO NOTHING",
        [user.id],
      );
    },
    async hasFinancialAccess(userId) {
      return (
        (
          await pool.query("SELECT 1 FROM financial_access WHERE user_id=$1", [
            userId,
          ])
        ).rows.length > 0
      );
    },
    async listFinancialDocuments({ search = "", status = "", offset = 0, kind = "" }) {
      const result = await pool.query(
        `SELECT d.id,d.kind,d.number,d.status,d.data,d.creator_id,d.created_at,d.version,u.name AS creator_name
        FROM financial_documents d JOIN users u ON u.id=d.creator_id
        WHERE ($1='' OR d.number ILIKE '%' || $1 || '%' OR d.data->>'customer' ILIKE '%' || $1 || '%')
        AND ($2='' OR d.status=$2) AND ($4='' OR d.kind=$4) ORDER BY d.created_at DESC,d.id LIMIT 51 OFFSET $3`,
        [
          search.slice(0, 150),
          status,
          Math.trunc(Math.max(0, Math.min(100000, Number(offset) || 0))),
          kind,
        ],
      );
      return {
        documents: result.rows.slice(0, 50),
        hasMore: result.rows.length > 50,
      };
    },
    async getFinancialDocument(id, withPdf = false) {
      const columns = withPdf ? '*' : metadataColumns;
      const row = (
        await pool.query(
          `SELECT ${columns} FROM financial_documents WHERE id=$1`,
          [id],
        )
      ).rows[0];
      return withPdf ? row : clean(row);
    },
    async financialHistory(id) {
      return (
        await pool.query(
          `SELECT h.id,h.action,h.created_at,u.name AS actor_name
        FROM financial_history h JOIN users u ON u.id=h.actor_id WHERE document_id=$1 ORDER BY h.id`,
          [id],
        )
      ).rows;
    },
    async createFinancialDocument({
      id,
      kind,
      data,
      issuer,
      actor,
      correctionOf = null,
    }) {
      return transaction(async (client) => {
        // Retry keys are scoped to the author; conflicts never overwrite existing data.
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [id]);
        const previous = (
          await client.query("SELECT * FROM financial_documents WHERE id=$1", [
            id,
          ])
        ).rows[0];
        if (previous) {
          if (previous.creator_id !== actor || previous.kind !== kind ||
              previous.correction_of !== correctionOf ||
              !isDeepStrictEqual(previous.data, data)) throw conflict();
          return clean(previous);
        }
        if (correctionOf) {
          const original = (
            await client.query(
              "SELECT status,kind FROM financial_documents WHERE id=$1",
              [correctionOf],
            )
          ).rows[0];
          if (!original || original.status === "DRAFT" || original.kind !== kind) throw conflict();
        }
        const row = (
          await client.query(
            `INSERT INTO financial_documents(id,kind,data,issuer,creator_id,correction_of)
          VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,
            [
              id,
              kind,
              JSON.stringify(data),
              JSON.stringify(issuer),
              actor,
              correctionOf,
            ],
          )
        ).rows[0];
        await history(client, row, actor, "CREATED");
        return clean(row);
      });
    },
    async updateFinancialDocument({ id, version, data, issuer, actor }) {
      return transaction(async (client) => {
        const row = (
          await client.query(
            `UPDATE financial_documents SET data=$3,issuer=$4,version=version+1,updated_at=NOW()
          WHERE id=$1 AND version=$2 AND status='DRAFT' RETURNING *`,
            [id, version, JSON.stringify(data), JSON.stringify(issuer)],
          )
        ).rows[0];
        if (!row) throw conflict();
        await history(client, row, actor, "UPDATED");
        return clean(row);
      });
    },
    /**
     * @param {{id:string,version:number,pdf?:Buffer,docx?:Buffer,issuer?:object,actor:string,
     * confirmation?:any,prepare?:(document:any)=>Promise<{pdf:Buffer,docx:Buffer,data:object,confirmation:any}>}} input
     */
    async finalizeFinancialDocument({ id, version, pdf = null, docx = null, issuer = null, actor, confirmation = null, prepare }) {
      return transaction(async (client) => {
        const current = (await client.query(`SELECT ${metadataColumns} FROM financial_documents WHERE id=$1 FOR UPDATE`, [id])).rows[0];
        if (!current) throw conflict();
        if (current.status !== 'DRAFT') {
          if (current.finalized_from_version === version) return { ...clean(current), confirmationClaimed: false };
          throw conflict();
        }
        if (current.version !== version) throw conflict();

        let number = current.number;
        if (!number) {
          const invoice = current.kind === 'invoice';
          const sequence = invoice ? 'financial_invoice_number' : 'financial_quotation_number';
          const { n } = (await client.query(`SELECT nextval('${sequence}') AS n`)).rows[0];
          number = `NT-${invoice ? 'AR' : 'HP'}-${current.data.date.slice(0, 4)}-${String(n).padStart(6, '0')}`;
        }
        let data = current.data;
        if (prepare) {
          const prepared = await prepare({ ...clean(current), number, issuer: issuer ?? current.issuer });
          ({ data, pdf, docx, confirmation } = prepared);
          if (current.kind === 'invoice' && !current.data.referenceNumber && data.referenceNumber) {
            await client.query('SELECT pg_advisory_xact_lock(731, hashtext($1))', [data.referenceNumber]);
            const { occupied } = (await client.query(`SELECT EXISTS (
              SELECT 1 FROM financial_documents WHERE kind='invoice' AND id<>$1 AND data->>'referenceNumber'=$2
            ) OR EXISTS (
              SELECT 1 FROM submissions WHERE type='invoice'
                AND translate(data_json->>'referenceNumber', ' ' || chr(160) || chr(8239), '')=$2
            ) AS occupied`, [id, data.referenceNumber])).rows[0];
            if (occupied) {
              const resolution = current.number
                ? 'Kontrollige arve projektinumbrit või projektita arve viitenumbri seadet.'
                : 'Väljastage arve uuesti, et kasutada järgmist järjekorranumbrit.';
              throw Object.assign(new Error(`Viitenumber on juba teisel arvel kasutusel. ${resolution}`), { status: 409 });
            }
          }
        }
        let adoptedDownload;
        if (confirmation?.snapshotKey) {
          adoptedDownload = (await client.query(`SELECT id,status FROM financial_deliveries
            WHERE document_id=$1 AND snapshot_key=$2 AND purpose='download'
            AND (status <> 'SENT' OR created_at > NOW() - INTERVAL '60 seconds')
            ORDER BY created_at DESC LIMIT 1`, [id, confirmation.snapshotKey])).rows[0];
        }
        const confirmationClaimed = Boolean(confirmation && !adoptedDownload);
        const row = (
          await client.query(
            `UPDATE financial_documents SET pdf=$3,docx=$4,status='READY',version=version+1,updated_at=NOW(),
            confirmed_at=NOW(),confirmed_by=$5,confirmation_delivery_status=$6,issuer=COALESCE($7::jsonb,issuer),
            number=$8,data=$9,finalized_from_version=$2,adopted_download_id=$10
          WHERE id=$1 RETURNING ${metadataColumns}`,
            [id, version, pdf, docx, actor, adoptedDownload?.status ?? (confirmationClaimed ? 'SENDING' : null),
              issuer, number, JSON.stringify(data), adoptedDownload?.id ?? null],
          )
        ).rows[0];
        if (!row) throw conflict();
        if (confirmationClaimed) {
          await client.query(`INSERT INTO financial_deliveries(id,document_id,actor_id,recipient,subject,message,status,purpose,snapshot_key)
            VALUES($1,$2,$3,$4,$5,$6,'SENDING','confirmation',$7)`,
          [confirmation.deliveryId, id, actor, confirmation.recipient, confirmation.subject, confirmation.message, confirmation.snapshotKey || null]);
        }
        await history(client, row, actor, "FINALIZED");
        return { ...clean(row), confirmationClaimed };
      });
    },
    async finishFinancialConfirmation({ id, deliveryId, actor, accepted }) {
      return transaction(async (client) => {
        const status = accepted ? 'SENT' : 'UNCERTAIN';
        const result = await client.query(`UPDATE financial_deliveries SET status=$3,completed_at=NOW()
          WHERE id=$1 AND document_id=$2 AND purpose='confirmation' AND status='SENDING' RETURNING id`, [deliveryId,id,status]);
        if (!result.rows.length) throw conflict();
        const row = (await client.query(`UPDATE financial_documents SET confirmation_delivery_status=$2,updated_at=NOW()
          WHERE id=$1 RETURNING *`, [id,status])).rows[0];
        await history(client,row,actor,`CONFIRMATION_${status}`);
        return clean(row);
      });
    },
    async claimInvoiceDownload({ id, actor, recipient, subject, message, snapshotKey, legacy = false }) {
      return transaction(async (client) => {
        // Serialize claims across users, browser tabs and application instances.
        const table = legacy ? 'submissions' : 'financial_documents';
        const column = legacy ? 'legacy_submission_id' : 'document_id';
        await client.query(`SELECT id FROM ${table} WHERE id=$1 FOR UPDATE`, [id]);
        const previous = await client.query(`SELECT id FROM financial_deliveries
          WHERE ${column}=$1 AND snapshot_key=$2
          AND (status <> 'SENT' OR created_at > NOW() - INTERVAL '60 seconds') LIMIT 1`, [id, snapshotKey]);
        if (previous.rows.length) return null;
        const deliveryId = randomUUID();
        await client.query(`INSERT INTO financial_deliveries(id,${column},actor_id,recipient,subject,message,status,purpose,snapshot_key)
          VALUES($1,$2,$3,$4,$5,$6,'SENDING','download',$7)`, [deliveryId,id,actor,recipient,subject,message,snapshotKey]);
        return deliveryId;
      });
    },
    async finishInvoiceDownload({ deliveryId, accepted }) {
      return transaction(async (client) => {
        const status = accepted ? 'SENT' : 'UNCERTAIN';
        const delivery = (await client.query(`UPDATE financial_deliveries SET status=$2,completed_at=NOW()
          WHERE id=$1 AND purpose='download' AND status='SENDING' RETURNING *`, [deliveryId, status])).rows[0];
        if (delivery?.document_id) {
          // Historical issuances have no delivery link. Preserve their existing completion rule.
          await client.query(`UPDATE financial_documents SET confirmation_delivery_status=$2
            WHERE id=$1 AND confirmation_delivery_status='SENDING'
            AND (adopted_download_id=$3 OR (finalized_from_version IS NULL AND adopted_download_id IS NULL
              AND confirmed_at >= $4 AND NOT EXISTS
                (SELECT 1 FROM financial_deliveries WHERE document_id=$1 AND purpose='confirmation')))`,
          [delivery.document_id, status, delivery.id, delivery.created_at]);
        }
      });
    },
    async claimFinancialDelivery({ id, actor, recipient, subject, message }) {
      return transaction(async (client) => {
        const row = (
          await client.query(
            `UPDATE financial_documents SET status='SENDING',version=version+1,updated_at=NOW()
          WHERE id=$1 AND status='READY' RETURNING *`,
            [id],
          )
        ).rows[0];
        if (!row) throw conflict();
        const deliveryId = randomUUID();
        await client.query(
          `INSERT INTO financial_deliveries(id,document_id,actor_id,recipient,subject,message,status)
          VALUES($1,$2,$3,$4,$5,$6,'SENDING')`,
          [deliveryId, id, actor, recipient, subject, message],
        );
        await history(client, row, actor, "SEND_STARTED");
        return { row, deliveryId };
      });
    },
    async finishFinancialDelivery({ id, deliveryId, actor, accepted }) {
      return transaction(async (client) => {
        const status = accepted ? "SENT" : "UNCERTAIN";
        await client.query(
          "UPDATE financial_deliveries SET status=$2,completed_at=NOW() WHERE id=$1",
          [deliveryId, status],
        );
        const row = (
          await client.query(
            `UPDATE financial_documents SET status=$2,version=version+1,updated_at=NOW()
          WHERE id=$1 AND status='SENDING' RETURNING *`,
            [id, status],
          )
        ).rows[0];
        if (!row) throw conflict();
        await history(client, row, actor, status);
        return clean(row);
      });
    },
  };
}
