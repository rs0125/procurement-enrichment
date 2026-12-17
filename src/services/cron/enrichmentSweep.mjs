import { sweepImages } from './imageSweeps.mjs';
import { sweepProximity, proximityCandidates } from './proximitySweep.mjs';
import { operation,reportDiagnostic } from '../../lib/runtime/diagnostics.mjs';

export function createEnrichmentSweep({ repository, proximity, services, runLog, configured, micromarkets }) {
  const specs = [
    { name: 'labels', stage: 'label', service: 'image-label', limit: 50, duration: 160000 },
    { name: 'documents', stage: 'document', service: 'document-kind', limit: 50, duration: 60000 },
    { name: 'websiteImages', stage: 'website', service: 'website-approval', limit: 12, duration: 160000 },
  ];
  async function preview() {
    const stages = {};
    for (const spec of specs) stages[spec.name] = { backlog: await repository.bounded('backlog', spec.stage), limit: spec.limit };
    const { rows, skippedCategories } = await proximityCandidates(proximity);
    stages.proximity = { eligibleSample: rows.length, limit: 5, skippedCategories };
    return { status: 'DRY_RUN', configured: configured(), stages };
  }

  async function work({ signal,jobId,jobName:parentJobName='sweep_warehouse_enrichment' }) {
    signal.throwIfAborted();
    const context={jobId,jobName:parentJobName};
    const stages = {};
    async function runStage(name, duration, action, jobName) {
      if (signal.aborted) { stages[name] = { status: 'PARTIAL', reason: 'interrupted' }; return; }
      let log;
      const controller = new AbortController(), started = Date.now();
      const timer = setTimeout(() => controller.abort(), duration);
      timer.unref?.();
      const stageSignal = AbortSignal.any([signal, controller.signal]);
      try {
        log = jobName ? await runLog.tryStart(jobName, 15 * 60000, { executor: 'warehouse-enricher' }) : null;
        if (jobName && !log) { stages[name] = { status: 'SKIPPED', reason: 'already_running' }; return; }
        stageSignal.throwIfAborted();
        stages[name] = await action(stageSignal);
      }
      catch (error) { stages[name] = { status: stageSignal.aborted ? 'PARTIAL' : 'FAILED',
        reason: stageSignal.aborted ? 'interrupted' : error.statusCode === 503 ? 'configuration_missing' : 'stage_failed',
        diagnostic:reportDiagnostic(error,{jobName:jobName??parentJobName,jobId:log?.id??jobId,parentJobId:jobId,action:name,operation:'run_stage'}) }; }
      finally { clearTimeout(timer); }
      if (log) {
        try { await runLog.finish(log.id, stages[name].status, Date.now() - started, stages[name]); }
        catch(error) { stages[name] = { ...stages[name], status: 'PARTIAL', warning: 'Stage audit completion failed',
          diagnostic:reportDiagnostic(error,{jobName,jobId:log.id,parentJobId:jobId,operation:'record_completion'}) }; }
      }
    }
    // Run and audit tagging before image reconciliation, so an image sweep
    // failure cannot prevent missing tags or polygon edits from being repaired.
    if (micromarkets) await runStage('micromarkets', 60000,
      signal => micromarkets.work({signal}), 'sweep_warehouse_micromarkets');
    const reconciliation = await operation({...context,operation:'reconcile'},()=>repository.bounded('reconcile'));
    await operation({...context,operation:'expire_claims'},()=>repository.bounded('expireClaims'));
    // The legacy label lock also covers the independently callable subtype action.
    await runStage('images', 230000, async labelSignal => {
      for (const spec of specs.slice(0, 2)) {
        await runStage(spec.name, spec.duration, stageSignal => sweepImages({ repository, services, ...spec,...context,
          signal: AbortSignal.any([labelSignal, stageSignal]) }));
      }
      return { status: ['labels','documents'].some(name => stages[name].status !== 'SUCCESS') ? 'PARTIAL' : 'SUCCESS' };
    }, 'sweep_warehouse_image_labels');
    const website = specs[2];
    await runStage(website.name, website.duration,
      stageSignal => sweepImages({ repository, services, ...website,...context, signal: stageSignal }), 'sweep_warehouse_website_images');
    await runStage('proximity', 160000, stageSignal => sweepProximity({ model: proximity, services, runLog,...context, signal: stageSignal }));
    const values = Object.values(stages);
    return { status: values.every(stage => stage.status === 'FAILED') ? 'FAILED'
      : values.some(stage => stage.status !== 'SUCCESS') ? 'PARTIAL' : 'SUCCESS',
      ...(services.deliveryMode==='queue'?{reporting:'dispatch'}:{}),reconciliation, stages };
  }
  return { preview, work };
}
