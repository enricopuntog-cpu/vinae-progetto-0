-- WI-EXECUTION-17 / F — pulizia del banco isolato dopo il ciclo locale (solo banco: lo script rifiuta ogni altro database).
-- Con `session_replication_role = replica` i trigger di sola aggiunta non scattano: è il modo già usato dalle griglie per ripulire un banco.
set session_replication_role = replica;
delete from brain.task_evidence;
delete from brain.tasks;
delete from brain.events;
delete from brain.agents;
delete from catalog.source_proposal_evidence;
delete from catalog.contribution_submissions;
delete from catalog.contributions;
delete from catalog.external_identifiers;
delete from catalog.wine_formats;
delete from catalog.wine_vintages;
delete from catalog.wines;
delete from catalog.producers;
delete from catalog.territory_edges;
delete from catalog.territories;
delete from catalog.canonical_events;
delete from catalog.source_records;
delete from catalog.import_snapshots;
delete from catalog.import_runs;
delete from catalog.source_ingest_rules where source_id in (select id from catalog.sources where code = 'SINT-F');
delete from catalog.sources where code = 'SINT-F';
set session_replication_role = origin;
