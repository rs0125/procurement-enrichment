export function createMicroMarketSweep({repository, maxPages=40}) {
  let cursor = 0;
  return {
    async work({signal}) {
      const result = {status:'SUCCESS',scanned:0,updated:0,changed:0,morePending:false};
      for (let page=0; page<maxPages; page++) {
        signal?.throwIfAborted();
        const batch = await repository.page({after:cursor,signal});
        result.scanned += batch.scanned;
        result.updated += batch.updated;
        result.changed += batch.changes.length;
        cursor = batch.nextAfter ?? 0;
        if (batch.nextAfter == null) return result;
      }
      return {...result,status:'PARTIAL',morePending:true,nextAfter:cursor};
    },
  };
}
