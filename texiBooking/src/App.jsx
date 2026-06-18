import React, { Suspense, lazy } from 'react'
import { BrowserRouter,Routes,Route, useLocation } from 'react-router-dom'

const Home = lazy(() => import('./components/Home'));
const About = lazy(() => import('./components/About'));
const Contact = lazy(() => import('./components/Contact'));
const Nav = lazy(() => import('./components/Nav'));
const Footer = lazy(() => import('./components/Footer'));
const Login = lazy(() => import('./components/Login'));
const Register = lazy(() => import('./components/Register'));
const Profile = lazy(() => import('./components/user/profile'));
const ProtectedRoute = lazy(() => import('./components/ProtectedRoute'));
const ForgotPassword = lazy(() => import('./components/ForgotPassword'));
const ResetPassword = lazy(() => import('./components/ResetPassword'));
const MyRides = lazy(() => import('./components/MyRides'));
const VendorRoute = lazy(() => import('./components/VendorRoute'));
const VendorLayout = lazy(() => import('./components/vendor/VendorLayout'));
const VendorDashboard = lazy(() => import('./components/vendor/VendorDashboard'));
const VendorKyc = lazy(() => import('./components/vendor/VendorKyc'));
const VendorVehicles = lazy(() => import('./components/vendor/VendorVehicles'));
const VendorAvailability = lazy(() => import('./components/vendor/VendorAvailability'));
const VendorRequests = lazy(() => import('./components/vendor/VendorRequests'));
const VendorSettings = lazy(() => import('./components/vendor/VendorSettings'));
const VendorActiveRide = lazy(() => import('./components/vendor/VendorActiveRide'));
const VendorHistory = lazy(() => import('./components/vendor/VendorHistory'));
const VendorMap = lazy(() => import('./components/vendor/VendorMap'));
const VendorEarnings = lazy(() => import('./components/vendor/VendorEarnings'));
const VendorNotifications = lazy(() => import('./components/vendor/VendorNotifications'));
const AdminRoute = lazy(() => import('./components/AdminRoute'));
const AdminLayout = lazy(() => import('./components/admin/AdminLayout'));
const AdminDashboard = lazy(() => import('./components/admin/AdminDashboard'));
const AdminProfile = lazy(() => import('./components/admin/AdminProfile'));
const AdminLogin = lazy(() => import('./components/admin/AdminLogin'));
const AdminUsers = lazy(() => import('./components/admin/AdminUsers'));
const AdminBlockedUsers = lazy(() => import('./components/admin/AdminBlockedUsers'));
const AdminDrivers = lazy(() => import('./components/admin/AdminDrivers'));
const AdminBlockedDrivers = lazy(() => import('./components/admin/AdminBlockedDrivers'));
const AdminRides = lazy(() => import('./components/admin/AdminRides'));
const AdminKyc = lazy(() => import('./components/admin/AdminKyc'));
const AdminPayments = lazy(() => import('./components/admin/AdminPayments'));
const AdminEarnings = lazy(() => import('./components/admin/AdminEarnings'));
const AdminNotifications = lazy(() => import('./components/admin/AdminNotifications'));
const AdminReviews = lazy(() => import('./components/admin/AdminReviews'));
const AdminSupport = lazy(() => import('./components/admin/AdminSupport'));
const AdminSettings = lazy(() => import('./components/admin/AdminSettings'));
const NotFound = lazy(() => import('./components/NotFound'));
const SessionWatcher = lazy(() => import('./components/SessionWatcher'));

const AppShell = () => {
  const location = useLocation();
  const hideChrome = location.pathname.startsWith('/admin') || location.pathname.startsWith('/vendor');
  const hideFooter = location.pathname.startsWith('/admin') || location.pathname.startsWith('/vendor');

  return (
    <Suspense fallback={<div className='page-loading'>Loading...</div>}>
      <SessionWatcher />
      {!hideChrome && <Nav/>}
      <Routes>
        <Route path='/' element={<Home/>}/>
        <Route path='/about' element={<About/>}/>
        <Route path='/contact' element={<Contact/>}/>
        <Route path='/login' element={<Login/>} />
        <Route path='/register' element={<Register/>} />
        <Route path='/forgot-password' element={<ForgotPassword/>} />
        <Route path='/reset-password' element={<ResetPassword/>} />
        <Route path='/admin/login' element={<AdminLogin />} />
        <Route element={<ProtectedRoute />}>
          <Route path='/profile' element={<Profile/>} />
          <Route path='/my-rides' element={<MyRides/>} />
          <Route element={<VendorRoute />}>
            <Route path='/vendor' element={<VendorLayout />}>
              <Route index element={<VendorDashboard />} />
              <Route path='kyc' element={<VendorKyc />} />
              <Route path='vehicles' element={<VendorVehicles />} />
              <Route path='availability' element={<VendorAvailability />} />
              <Route path='requests' element={<VendorRequests />} />
              <Route path='active' element={<VendorActiveRide />} />
              <Route path='map' element={<VendorMap />} />
              <Route path='earnings' element={<VendorEarnings />} />
              <Route path='history' element={<VendorHistory />} />
              <Route path='notifications' element={<VendorNotifications />} />
              <Route path='settings' element={<VendorSettings />} />
            </Route>
          </Route>
          <Route element={<AdminRoute />}>
            <Route path='/admin' element={<AdminLayout />}>
              <Route index element={<AdminDashboard />} />
              <Route path='users' element={<AdminUsers />} />
              <Route path='blocked-users' element={<AdminBlockedUsers />} />
              <Route path='drivers' element={<AdminDrivers />} />
              <Route path='blocked-drivers' element={<AdminBlockedDrivers />} />
              <Route path='kyc' element={<AdminKyc />} />
              <Route path='rides' element={<AdminRides />} />
              <Route path='payments' element={<AdminPayments />} />
              <Route path='earnings' element={<AdminEarnings />} />
              <Route path='notifications' element={<AdminNotifications />} />
              <Route path='reviews' element={<AdminReviews />} />
              <Route path='settings' element={<AdminSettings />} />
              <Route path='support' element={<AdminSupport />} />
              <Route path='profile' element={<AdminProfile />} />
            </Route>
          </Route>
          <Route path='*' element={<NotFound />} />
        </Route>
      </Routes>
      {!hideFooter && <Footer />}
    </Suspense>
  );
};

function App() {
  return (
    <BrowserRouter>
      <AppShell />
    </BrowserRouter>
  );
}

export default App
