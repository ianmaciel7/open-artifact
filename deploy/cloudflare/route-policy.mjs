// Version deployment alone does not update the workers.dev routing settings.
export function assertProductionRouting(settings) {
  if (settings?.enabled !== true || settings?.previews_enabled !== false) {
    throw new Error(
      'Expected workers.dev enabled and version URLs disabled (enabled: true, previews_enabled: false). '
      + 'Disable Preview/version URLs in the Worker subdomain settings before release.',
    );
  }
}

export async function ensureProductionRouting({ api, script, log = console.log }) {
  const path = script + '/subdomain';
  const current = await api(path);
  if (current?.enabled !== true) {
    assertProductionRouting(current);
  }
  if (current.previews_enabled === false) {
    return { updated: false, settings: current };
  }
  if (current.previews_enabled !== true) {
    assertProductionRouting(current);
  }
  let updated;
  try {
    updated = await api(path, {
      method: 'POST',
      body: { enabled: true, previews_enabled: false },
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      'Worker version URLs are still enabled and automatic update failed (' + detail + '). '
      + 'Disable Preview/version URLs in Cloudflare (Worker > Settings > Domains & Routes, or POST ' + path
      + ' with {"enabled":true,"previews_enabled":false}) before releasing.',
    );
  }
  assertProductionRouting(updated);
  log('Disabled Worker version URLs (enabled: true, previews_enabled: false).');
  return { updated: true, settings: updated };
}

