import AuthGuard from "./AuthGuard";

const VendorRoute = () => {
  return <AuthGuard role="vendor" />;
};

export default VendorRoute;
