import { GedcomDataSource } from '@oaksjs/datasource';
import { PaneSession, PluginBundleLoader } from '@oaksjs/shell';
import HARDCODED_GEDCOM from './family.ged?raw';

// Change this to any valid OAKS v1 plugin manifest URL (or pass ?plugin=<url>):
//   '/examples/minimal-plugin/manifest.json'
//   'https://example.com/my-plugin/manifest.json'
const PLUGIN_MANIFEST_URL =
  new URLSearchParams(window.location.search).get('plugin') ??
  '/examples/minimal-plugin/manifest.json';

async function main() {
  const container = document.getElementById('pane')!;
  const dataSource = new GedcomDataSource({
    id: 'minimal',
    label: 'Minimal Family',
    gedcomText: HARDCODED_GEDCOM,
  });
  const rootPersonId = await dataSource.getDefaultRootPersonId();

  const loader = new PluginBundleLoader();
  const manifestUrl = new URL(PLUGIN_MANIFEST_URL, window.location.href).href;
  const manifest = await loader.fetchManifest(manifestUrl);
  // Security: minimal-shell only auto-runs offline plugins. Production shells MUST also
  // display an explicit approval dialog before running any uncurated or network-enabled plugin.
  if (manifest.networkAccess.length > 0) {
    throw new Error(
      `Refusing to auto-mount network-enabled plugin "${manifest.id}" without user approval.`,
    );
  }
  const verified = await loader.loadVerifiedBundle(manifest, manifestUrl);

  const session = new PaneSession({
    paneId: 'main',
    container,
    dataSource,
    locale: 'en',
    rootPersonId,
    selectedPersonId: rootPersonId,
    callbacks: {
      onRequestRootPerson: (personId) => {
        session.setRootPerson(personId);
        session.setSelectedPerson(personId);
      },
      onFatalError: (err) => {
        container.textContent = `Plugin error: ${err.message}`;
      },
    },
  });

  await session.mountBundle(verified);
}

main().catch((err) => {
  document.getElementById('pane')!.textContent = String(err);
});
