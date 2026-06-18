import AuthGuard from "./AuthGuard";

const ProtectedRoute = () => {
  return <AuthGuard />;
};

export default ProtectedRoute;
