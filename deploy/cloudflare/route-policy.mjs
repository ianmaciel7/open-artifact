// Version deployment alone does not update the workers.dev routing settings.
export function assertProductionRouting(settings) {
  if (settings?.enabled !== true || settings?.previews_enabled !== false) {
    throw new Error('Expected workers.dev enabled and version URLs disabled. Check the Worker subdomain settings before release.');
  }
}
