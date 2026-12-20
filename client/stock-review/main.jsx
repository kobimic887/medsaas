import { createRoot } from 'react-dom/client';
import { HashRouter, Routes, Route, Navigate } from 'react-router-dom';
import Dashboard from '@/layouts/dashboard';
import { ReviewProvider } from './pages';
import '@/tailwind.css';
import './review.css';

createRoot(document.getElementById('root')).render(<HashRouter><ReviewProvider><Routes>
  <Route path="/dashboard/*" element={<Dashboard/>}/>
  <Route path="*" element={<Navigate replace to="/dashboard/pyxis-admin"/>}/>
</Routes></ReviewProvider></HashRouter>);
