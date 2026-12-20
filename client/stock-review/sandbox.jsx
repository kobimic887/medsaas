import { useMaterialTailwindController, setOpenSidenav } from '@/context';
import { Bars3Icon } from '@heroicons/react/24/outline';
export const useAuth = () => ({ user: { username: 'Reviewer' }, isAdmin: () => false });
export const usePyxisAdmin = () => ({ isPyxisAdmin: true });
export const PyxisAdminProvider = ({ children }) => children;
export const useBranding = () => ({ platformName: 'Pyxis Discovery' });
export const Footer = () => null;
export function DashboardNavbar() {
  const [state, dispatch] = useMaterialTailwindController();
  return <div className="review-nav">
    <button aria-label="Toggle navigation" onClick={() => setOpenSidenav(dispatch, !state.openSidenav)}><Bars3Icon width={20}/></button>
    <b>Pyxis Admin</b><span>Stock integration</span><strong>Sandbox · Synthetic data</strong>
  </div>;
}
