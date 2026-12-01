import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { requestMediaPermissionsFast } from './utils/mediaPermissions';

// Kick off microphone permission request immediately on load/reload without camera stall
void requestMediaPermissionsFast({ audio: true, video: false, isUserGesture: false });

createRoot(document.getElementById('root')!).render(<App />);
