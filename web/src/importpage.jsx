import { Importer } from './importer.jsx';
import { useT } from './store.js';
import { Icon } from './components.jsx';
import { SpotifyLookup, ImageList } from './tools.jsx';

// the import lives on its own page: sign in -> see what you have -> pick -> status
export function ImportPage() {
  const t = useT();
  return (
    <div className="page">
      <h1>{t('importPageTitle')}</h1>
      <ol className="steps">
        <li><Icon n="user" size={18} /><span>{t('step1')}</span></li>
        <li><Icon n="queue" size={18} /><span>{t('step2')}</span></li>
        <li><Icon n="down" size={18} /><span>{t('step3')}</span></li>
      </ol>
      <SpotifyLookup />
      <ImageList />
      <Importer />
    </div>
  );
}
