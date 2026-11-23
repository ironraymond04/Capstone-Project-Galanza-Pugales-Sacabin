import { Navigate } from "react-router";
import { useAuth } from "../context/AuthContext";

export const ROLE_ROUTES = {
    student: "/student",
    staff: "/staff",
    admin: "/admin",
};

// Wraps public pages (Home, Login, Signup). If the visitor already has a
// valid session (e.g. opening the site in a new tab), send them straight
// to the dashboard that matches their role.

export function PublicRoute({ children }){
    const { session, profile, initialized } = useAuth();

  // Only block on the very first auth check, so we don't flash the home page
  // before redirecting. Later loading states (e.g. during login) must NOT
  // unmount the page, or Login would lose its error messages.
  if (!initialized) return <div>Loading...</div>;

  const destination = session && profile ? ROLE_ROUTES[profile.role] : null;
  if (destination) return <Navigate to={destination} replace />;

  return children;

}