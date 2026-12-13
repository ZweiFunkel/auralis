import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App.jsx';
import { ErrorBoundary } from './errorboundary.jsx';
import '@fontsource-variable/inter';
import './styles.css';
import './webupdate.js';
import { startNative } from './native.js';
startNative();

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <ErrorBoundary><App /></ErrorBoundary>
    </BrowserRouter>
  </StrictMode>
);

// no browser long-press / right-click menu on touch devices (inputs keep copy / paste)
document.addEventListener('contextmenu', (e) => {
  if (matchMedia('(pointer: coarse)').matches && !e.target.closest?.('input, textarea, [contenteditable]')) e.preventDefault();
});
