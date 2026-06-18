import AuthGuard from "./AuthGuard";

const AdminRoute = () => {
  return <AuthGuard role="admin" />;
};

export default AdminRoute;
