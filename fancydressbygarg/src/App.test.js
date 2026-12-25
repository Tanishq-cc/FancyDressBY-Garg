import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import App from './App';

beforeEach(() => {
  window.history.replaceState({}, '', '/');
  window.localStorage.removeItem('house-of-garg-bookings');
  window.localStorage.removeItem('house-of-garg-users');
  window.localStorage.removeItem('house-of-garg-dresses');
  window.localStorage.removeItem('house-of-garg-deleted-dresses');
  window.localStorage.removeItem('house-of-garg-session');
  const apiBookings = new Map();
  const apiCustomers = new Map();
  const apiSizeProfiles = [];
  const apiEnquiries = new Map();
  let activeCustomerSession = null;
  let adminDashboard = { initialized: false, dresses: [], bookings: [], users: [] };
  [
    { name: 'Guest', email: 'family@example.com', password: 'family-password', phone: '', address: '', previousEmails: [undefined, null], orders: 0, joined: '24 Dec 2026', status: 'Active' },
    { name: 'Riya Sharma', email: 'riya@example.com', password: 'riya-password', phone: '9876543210', address: '12 Garden Road, Jaipur', orders: 1, joined: '24 Dec 2026', status: 'Active' },
    { name: 'Booking Owner', email: 'owner@example.com', password: 'owner-password', phone: '9876500003', address: '', orders: 0, joined: '24 Dec 2026', status: 'Active' },
    { name: 'Buyer', email: 'buyer@example.com', password: 'buyer-password', phone: '', address: '', orders: 0, joined: '24 Dec 2026', status: 'Active' },
  ].forEach((customer) => apiCustomers.set(customer.email, customer));
  const apiResponse = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
  global.fetch = jest.fn(async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : {};
    if (url === '/api/catalog') return apiResponse({ initialized: false, dresses: [], bookings: [] });
    if (url === '/api/auth/send-otp') return apiResponse({ message: 'Verification code sent.' });
    if (url === '/api/auth/verify-otp') return apiResponse({ message: 'Email verified.' });
    if (url === '/api/auth/admin/login') return apiResponse({ admin: { name: 'Store Admin', email: body.email, role: 'Admin' } });
    if (url === '/api/auth/admin/session') return apiResponse({ admin: { email: 'admin@example.com', role: 'Admin' } });
    if (url === '/api/auth/admin/logout') return apiResponse({ message: 'Signed out.' });
    if (url === '/api/auth/customer/session') {
      if (!activeCustomerSession) return apiResponse({ message: 'Customer session expired.' }, 401);
      const { password, ...customer } = activeCustomerSession;
      return apiResponse({ customer });
    }
    if (url === '/api/auth/customer/login') {
      const email = String(body.email || '').trim().toLowerCase();
      const customer = apiCustomers.get(email);
      if (!customer || customer.password !== String(body.password || '')) {
        return apiResponse({ message: 'Email or password is incorrect. Sign up first if you do not have an account.' }, 401);
      }
      activeCustomerSession = customer;
      const { password, ...safeCustomer } = customer;
      return apiResponse({ customer: safeCustomer });
    }
    if (url === '/api/auth/customer/logout') {
      activeCustomerSession = null;
      return apiResponse({ message: 'Signed out.' });
    }
    if (url === '/api/auth/customer/profile') {
      if (!activeCustomerSession) return apiResponse({ message: 'Customer sign-in is required.' }, 401);
      const oldEmail = activeCustomerSession.email;
      const previousEmails = body.email === oldEmail
        ? activeCustomerSession.previousEmails || []
        : [...new Set([...(activeCustomerSession.previousEmails || []), oldEmail])];
      const updatedCustomer = { ...activeCustomerSession, ...body, previousEmails };
      if (body.email !== oldEmail) apiCustomers.delete(oldEmail);
      apiCustomers.set(body.email, updatedCustomer);
      activeCustomerSession = updatedCustomer;
      const { password, ...safeCustomer } = updatedCustomer;
      return apiResponse({ customer: safeCustomer });
    }
    if (url === '/api/customer/size-profiles') {
      if (!activeCustomerSession) return apiResponse({ message: 'Customer sign-in is required.' }, 401);
      const ownerProfiles = apiSizeProfiles.filter((profile) => profile.owner === activeCustomerSession.email);
      if (options.method === 'POST') {
        const profile = { ...body, id: `profile-${apiSizeProfiles.length + 1}`, owner: activeCustomerSession.email };
        apiSizeProfiles.push(profile);
        const { owner, ...safeProfile } = profile;
        return apiResponse({ profile: safeProfile }, 201);
      }
      return apiResponse({ profiles: ownerProfiles.map(({ owner, ...profile }) => profile) });
    }
    const sizeProfileMatch = url.match(/^\/api\/customer\/size-profiles\/([^/?]+)/);
    if (sizeProfileMatch) {
      if (!activeCustomerSession) return apiResponse({ message: 'Customer sign-in is required.' }, 401);
      const profileIndex = apiSizeProfiles.findIndex((profile) => profile.id === decodeURIComponent(sizeProfileMatch[1])
        && profile.owner === activeCustomerSession.email);
      if (profileIndex < 0) return apiResponse({ message: 'Size profile not found.' }, 404);
      if (options.method === 'DELETE') {
        apiSizeProfiles.splice(profileIndex, 1);
        return apiResponse({ message: 'Size profile deleted.' });
      }
      const profile = { ...apiSizeProfiles[profileIndex], ...body };
      apiSizeProfiles[profileIndex] = profile;
      const { owner, ...safeProfile } = profile;
      return apiResponse({ profile: safeProfile });
    }
    if (url === '/api/bulk-enquiries' && options.method === 'POST') {
      const enquiry = { ...body, id: `enquiry-${apiEnquiries.size + 1}`, status: 'Pending' };
      apiEnquiries.set(enquiry.id, enquiry);
      return apiResponse({ id: enquiry.id, status: enquiry.status }, 201);
    }
    if (url === '/api/admin/bulk-enquiries') return apiResponse({ enquiries: [...apiEnquiries.values()] });
    const publicEnquiryMatch = url.match(/^\/api\/bulk-enquiries\/([^?]+)/);
    if (publicEnquiryMatch) {
      const requestUrl = new URL(url, 'http://localhost');
      const enquiry = apiEnquiries.get(decodeURIComponent(publicEnquiryMatch[1]));
      if (!enquiry || enquiry.email !== requestUrl.searchParams.get('email')) {
        return apiResponse({ message: 'No enquiry matched that ID and email address.' }, 404);
      }
      return apiResponse({ id: enquiry.id, status: enquiry.status });
    }
    const sendQuotationMatch = url.match(/^\/api\/admin\/bulk-enquiries\/([^/]+)\/send-quotation$/);
    if (sendQuotationMatch && options.method === 'POST') {
      const id = decodeURIComponent(sendQuotationMatch[1]);
      const enquiry = { ...apiEnquiries.get(id), quotation: { ...apiEnquiries.get(id).quotation, sentAt: new Date().toISOString() } };
      apiEnquiries.set(id, enquiry);
      return apiResponse({ enquiry, message: 'Quotation emailed to the contact.' });
    }
    const adminEnquiryMatch = url.match(/^\/api\/admin\/bulk-enquiries\/([^/]+)$/);
    if (adminEnquiryMatch && options.method === 'PATCH') {
      const id = decodeURIComponent(adminEnquiryMatch[1]);
      const enquiry = { ...apiEnquiries.get(id), ...body };
      apiEnquiries.set(id, enquiry);
      return apiResponse({ enquiry });
    }
    const adminConvertMatch = url.match(/^\/api\/admin\/bulk-enquiries\/([^/]+)\/convert$/);
    if (adminConvertMatch && options.method === 'POST') {
      const id = decodeURIComponent(adminConvertMatch[1]);
      const enquiry = { ...apiEnquiries.get(id), status: 'Processing' };
      apiEnquiries.set(id, enquiry);
      return apiResponse({ bookings: [], message: 'Group enquiry converted to bookings.' });
    }
    if (url === '/api/admin/dashboard') return apiResponse(adminDashboard);
    if (url === '/api/admin/bootstrap') {
      body.bookings.forEach((booking) => apiBookings.set(String(booking.id), booking));
      adminDashboard = {
        initialized: true,
        ...body,
        users: body.users,
      };
      adminDashboard.users.forEach((customer) => apiCustomers.set(customer.email || customer.phone, customer));
      return apiResponse(adminDashboard);
    }
    if (url === '/api/auth/customer/register') {
      const existing = apiCustomers.get(body.email);
      if (existing?.password) return apiResponse({ message: 'An account already exists for this email.' }, 409);
      const customer = { ...existing, ...body, joined: existing?.joined || '24 Dec 2026', orders: existing?.orders || 0, status: 'Active' };
      apiCustomers.set(customer.email, customer);
      activeCustomerSession = customer;
      const { password, ...safeCustomer } = customer;
      return apiResponse({ customer: safeCustomer }, 201);
    }
    if (url === '/api/admin/costumes' || url.startsWith('/api/admin/costumes/')) {
      if (options.method === 'DELETE') {
        const id = decodeURIComponent(url.split('/').pop());
        adminDashboard = { ...adminDashboard, dresses: adminDashboard.dresses.filter((dress) => String(dress.id) !== id) };
        return apiResponse({ message: 'Costume deleted.' });
      }
      return apiResponse({ dress: body });
    }
    if (url.startsWith('/api/admin/customers/') && options.method === 'DELETE') {
      const customerId = decodeURIComponent(url.split('/').pop());
      const customer = adminDashboard.users.find((item) =>
        String(item.id) === customerId || item.email === customerId || item.phone === customerId);
      if (!customer) return apiResponse({ message: 'Customer not found.' }, 404);
      const emails = [customer.email, ...(customer.previousEmails || [])].filter(Boolean).map((email) => email.toLowerCase());
      const phone = customer.phone;
      adminDashboard = {
        ...adminDashboard,
        users: adminDashboard.users.filter((item) => item !== customer),
        bookings: adminDashboard.bookings.filter((booking) =>
          !emails.includes((booking.customerEmail || '').toLowerCase()) && (!phone || booking.customerPhone !== phone)),
      };
      return apiResponse({ message: 'Customer and booking history deleted.', dashboard: adminDashboard });
    }
    if (url === '/api/admin/bookings' || url === '/api/bookings') {
      const dresses = JSON.parse(window.localStorage.getItem('house-of-garg-dresses') || '[]');
      const dress = dresses.find((item) => String(item.id) === String(body.dressId)) || { name: 'Costume', price: 799, buyPrice: 2499 };
      const rentalDays = body.mode === 'rent'
        ? Math.max(1, (Date.parse(`${body.endDate}T12:00:00`) - Date.parse(`${body.startDate}T12:00:00`)) / 86400000)
        : 0;
      const dailyRate = body.mode === 'rent' ? dress.price : 0;
      const rentTotal = dailyRate * rentalDays * body.quantity;
      const selectedSizeProfile = apiSizeProfiles.find((profile) => profile.id === body.sizeProfileId
        && profile.owner === activeCustomerSession?.email);
      const booking = {
        ...body,
        id: Date.now() + apiBookings.size,
        dressName: dress.name,
        rentalDays,
        dailyRate,
        rentTotal,
        depositAmount: body.mode === 'rent' ? dailyRate * body.quantity : 0,
        depositRefunded: false,
        total: body.mode === 'rent' ? rentTotal + dailyRate * body.quantity : dress.buyPrice * body.quantity,
        bookingSource: url === '/api/admin/bookings' ? 'In-store' : 'Online',
        status: url === '/api/bookings' && body.mode === 'rent' ? 'Pending' : 'Confirmed',
        returnStatus: body.mode === 'rent' ? url === '/api/bookings' ? 'Pending' : 'Out' : null,
        ...(selectedSizeProfile ? { sizeProfileSnapshot: Object.fromEntries(
          Object.entries(selectedSizeProfile).filter(([key]) => key !== 'owner'),
        ) } : {}),
        createdAt: new Date().toISOString().slice(0, 10),
      };
      apiBookings.set(String(booking.id), booking);
      const customerKey = body.customerEmail || body.customerPhone;
      const existingCustomer = apiCustomers.get(customerKey);
      const customer = {
        name: body.customerName,
        email: body.customerEmail,
        phone: body.customerPhone,
        address: body.customerAddress,
        joined: existingCustomer?.joined || '24 Dec 2026',
        orders: (existingCustomer?.orders || 0) + 1,
        status: 'Active',
      };
      apiCustomers.set(customerKey, customer);
      return apiResponse({ booking, customer }, 201);
    }
    const adminBookingMatch = url.startsWith('/api/admin/bookings/') ? url.split('/').pop() : null;
    const customerCancelMatch = url.startsWith('/api/bookings/') ? url.split('/').slice(-2, -1)[0] : null;
    if (adminBookingMatch || customerCancelMatch) {
      const id = decodeURIComponent(adminBookingMatch || customerCancelMatch);
      const localBookings = JSON.parse(window.localStorage.getItem('house-of-garg-bookings') || '[]');
      const booking = apiBookings.get(id) || localBookings.find((item) => String(item.id) === String(id))
        || { id: Number(id), mode: 'rent', depositAmount: 799, rentalDays: 2, dailyRate: 799, quantity: 1, total: 2397, rentTotal: 1598, status: 'Confirmed', returnStatus: 'Out' };
      const updated = adminBookingMatch
        ? body.action === 'return'
          ? {
              ...booking,
              returnStatus: 'Returned',
              returnedAt: new Date().toISOString().slice(0, 10),
              lateDays: 1,
              lateRentCharge: 799,
              depositRefunded: true,
              depositRefundedAt: new Date().toISOString().slice(0, 10),
            }
          : body.action === 'approve'
            ? { ...booking, status: 'Confirmed', returnStatus: 'Out' }
            : body.action === 'reject'
              ? { ...booking, status: 'Rejected', returnStatus: 'Rejected' }
              : body.action === 'damage'
                ? { ...booking, returnStatus: 'Damaged', damagedAt: new Date().toISOString().slice(0, 10) }
                : ['extend', 'modify'].includes(body.action)
                  ? { ...booking, ...body }
          : {
              ...booking,
              status: 'Cancelled',
              cancelledAt: new Date().toISOString().slice(0, 10),
              cancelledBy: 'Admin',
              depositRefunded: booking.mode === 'rent' && booking.depositAmount > 0 || booking.depositRefunded,
              depositRefundedAt: booking.mode === 'rent' && booking.depositAmount > 0 ? new Date().toISOString().slice(0, 10) : booking.depositRefundedAt,
              returnStatus: booking.mode === 'rent' ? 'Cancelled' : booking.returnStatus,
            }
        : {
            ...booking,
            status: 'Cancelled',
            cancelledAt: new Date().toISOString().slice(0, 10),
            cancelledBy: 'User',
            depositRefunded: booking.mode === 'rent' && booking.depositAmount > 0 || booking.depositRefunded,
            depositRefundedAt: booking.mode === 'rent' && booking.depositAmount > 0 ? new Date().toISOString().slice(0, 10) : booking.depositRefundedAt,
            returnStatus: booking.mode === 'rent' ? 'Cancelled' : booking.returnStatus,
          };
      apiBookings.set(String(id), updated);
      return apiResponse({ booking: updated });
    }
    return apiResponse({ message: 'Unhandled test API request.' }, 404);
  });
});

const signInAsAdmin = async (password = 'admin-password') => {
  fireEvent.change(screen.getByPlaceholderText('you@example.com'), { target: { value: 'admin@example.com' } });
  fireEvent.change(screen.getByPlaceholderText('Administrator password'), { target: { value: password } });
  fireEvent.click(screen.getByRole('button', { name: /log in as admin/i }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Admin dashboard' })).toBeInTheDocument());
};

const goToAdminLogin = () => {
  window.history.pushState({}, '', '/admin-login');
  fireEvent.popState(window);
};

test('lets an administrator delete a customer and their booking history after confirmation', async () => {
  const customer = {
    name: 'Customer to remove',
    email: 'remove@example.com',
    phone: '9876500010',
    previousEmails: [],
    joined: '24 Dec 2026',
    orders: 1,
    status: 'Active',
  };
  window.localStorage.setItem('house-of-garg-users', JSON.stringify([customer]));
  window.localStorage.setItem('house-of-garg-bookings', JSON.stringify([{
    id: 'booking-to-remove',
    customerEmail: customer.email,
    customerPhone: customer.phone,
    customerName: customer.name,
    dressName: 'Royal Maharaja',
    mode: 'buy',
    quantity: 1,
    total: 999,
    status: 'Confirmed',
    createdAt: '2026-12-24',
  }]));
  window.history.pushState({}, '', '/admin-login');
  render(<App />);
  await signInAsAdmin();
  fireEvent.click(screen.getByRole('button', { name: 'Families & users' }));

  fireEvent.click(await screen.findByRole('button', { name: `Delete ${customer.name}` }));
  expect(screen.getByRole('alertdialog')).toHaveTextContent('account, and all their booking history');
  fireEvent.click(screen.getByRole('button', { name: 'Delete customer' }));

  await waitFor(() => expect(screen.getByText('0 accounts')).toBeInTheDocument());
  await waitFor(() => expect(JSON.parse(window.localStorage.getItem('house-of-garg-bookings'))).toEqual([]));
  expect(global.fetch).toHaveBeenCalledWith('/api/admin/customers/remove%40example.com', expect.objectContaining({ method: 'DELETE' }));
});

test('opens the costume detail page with its chart and live rent-or-buy bill', async () => {
  render(<App />);

  expect(screen.getByRole('img', { name: 'House of Garg emblem' })).toBeInTheDocument();
  expect(screen.getByText('Royal Maharaja')).toBeInTheDocument();
  expect(screen.getByText(/₹799/)).toBeInTheDocument();
  fireEvent.click(screen.getAllByRole('button', { name: 'Buy' })[0]);
  expect(screen.getByText(/₹2,499/)).toBeInTheDocument();

  fireEvent.click(screen.getAllByRole('button', { name: /view details & size chart/i })[0]);

  expect(screen.getByRole('heading', { name: 'Royal Maharaja' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Size chart' })).toBeInTheDocument();
  expect(screen.queryByText('XS')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: /confirm purchase · ₹2,499/i })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /^Rent/ }));
  const startDate = new Date();
  startDate.setDate(startDate.getDate() + 1);
  const endDate = new Date(startDate);
  endDate.setDate(endDate.getDate() + 3);
  const toInputDate = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  fireEvent.change(screen.getByLabelText('Rental start date'), { target: { value: toInputDate(startDate) } });
  fireEvent.change(screen.getByLabelText('Return date'), { target: { value: toInputDate(endDate) } });
  fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '2' } });
  fireEvent.change(screen.getByLabelText('Customer name'), { target: { value: 'Collection Customer' } });
  fireEvent.change(screen.getByLabelText('Phone number'), { target: { value: '9876500000' } });
  fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'collection@example.com' } });
  fireEvent.change(screen.getByLabelText('Address'), { target: { value: '1 Collection Road' } });
  expect(screen.getByText(/Refundable security deposit · one-day rent × 2/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /request rental · ₹6,392/i })).toBeInTheDocument();
  expect(screen.getByText('Total to pay')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /request rental · ₹6,392/i }));
  await waitFor(() => expect(screen.getByText('6 pieces available for selected dates')).toBeInTheDocument());
});

test('opens distinct family and administrator dashboards after sign-in', async () => {
  render(<App />);

  fireEvent.click(screen.getByRole('button', { name: /my account/i }));
  expect(screen.getByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Family / User' })).not.toBeInTheDocument();
  fireEvent.change(screen.getByPlaceholderText('you@example.com'), { target: { value: 'family@example.com' } });
  fireEvent.change(screen.getByPlaceholderText('At least 6 characters'), { target: { value: 'family-password' } });
  fireEvent.click(screen.getByRole('button', { name: /log in as user/i }));
  expect(await screen.findByRole('heading', { name: 'Welcome, Guest' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Dashboard' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /admin portal/i })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Admin dashboard' })).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Collection' }));
  fireEvent.click(screen.getAllByRole('button', { name: /view details & size chart/i })[0]);
  const rentalStart = new Date();
  rentalStart.setDate(rentalStart.getDate() + 1);
  const rentalEnd = new Date(rentalStart);
  rentalEnd.setDate(rentalEnd.getDate() + 2);
  const toInputDate = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  fireEvent.change(screen.getByLabelText('Rental start date'), { target: { value: toInputDate(rentalStart) } });
  fireEvent.change(screen.getByLabelText('Return date'), { target: { value: toInputDate(rentalEnd) } });
  fireEvent.change(screen.getByLabelText('Customer name'), { target: { value: 'Guest Family' } });
  fireEvent.change(screen.getByLabelText('Phone number'), { target: { value: '9876500001' } });
  fireEvent.change(screen.getByLabelText('Address'), { target: { value: '2 Guest Road' } });
  fireEvent.click(screen.getByRole('button', { name: /request rental · ₹2,397/i }));
  await waitFor(() => expect(screen.getByText('7 pieces available for selected dates')).toBeInTheDocument());
  fireEvent.click(screen.getByRole('button', { name: /guest/i }));
  expect(screen.getByRole('heading', { name: 'Bookings' })).toBeInTheDocument();
  expect(screen.getByText('₹2,397')).toBeInTheDocument();
  const expectedRentalRange = `${rentalStart.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })} – ${rentalEnd.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}`;
  expect(screen.getByText(expectedRentalRange)).toBeInTheDocument();

  goToAdminLogin();
  expect(screen.getByRole('heading', { name: 'Administrator sign in' })).toBeInTheDocument();
  expect(window.location.pathname).toBe('/admin-login');
  expect(screen.queryByRole('button', { name: 'Family / User' })).not.toBeInTheDocument();
  await signInAsAdmin();
  expect(screen.getByRole('button', { name: 'Admin dashboard' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Manage costumes' })).toBeInTheDocument();
  expect(screen.getByText(new RegExp(`Rent · ${expectedRentalRange}`))).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Recent bookings' })).toBeInTheDocument();
});

test('renders customer profiles that contain invalid legacy email aliases', async () => {
  render(<App />);
  fireEvent.click(screen.getByRole('button', { name: /my account/i }));
  fireEvent.change(screen.getByPlaceholderText('you@example.com'), { target: { value: 'family@example.com' } });
  fireEvent.change(screen.getByPlaceholderText('At least 6 characters'), { target: { value: 'family-password' } });
  fireEvent.click(screen.getByRole('button', { name: /log in as user/i }));

  expect(await screen.findByRole('heading', { name: 'Welcome, Guest' })).toBeInTheDocument();
  expect(screen.getByText('FAMILY ACCOUNT')).toBeInTheDocument();
});

test.each([
  {
    responseName: 'non-JSON HTML',
    readJson: async () => { throw new SyntaxError('Unexpected token <'); },
    errorText: 'The server returned a non-JSON response',
  },
  {
    responseName: 'an empty JSON payload',
    readJson: async () => ({}),
    errorText: 'valid customer session',
  },
])('does not sign in when the session API returns $responseName', async ({ readJson, errorText }) => {
  const fallbackFetch = global.fetch.getMockImplementation();
  global.fetch.mockImplementation(async (url, options = {}) => {
    if (url === '/api/auth/customer/session') {
      return { ok: true, status: 200, json: readJson };
    }
    return fallbackFetch(url, options);
  });
  render(<App />);

  expect(await screen.findByText((text) => text.includes(errorText))).toBeInTheDocument();
  expect(screen.queryByText('User account')).not.toBeInTheDocument();
  expect(window.localStorage.getItem('house-of-garg-session')).toBeNull();
});

test('rejects a user login when no registered account exists', async () => {
  render(<App />);

  fireEvent.click(screen.getByRole('button', { name: /my account/i }));
  fireEvent.change(screen.getByPlaceholderText('you@example.com'), { target: { value: 'unknown@example.com' } });
  fireEvent.change(screen.getByPlaceholderText('At least 6 characters'), { target: { value: 'unknown-password' } });
  fireEvent.click(screen.getByRole('button', { name: /log in as user/i }));

  expect(await screen.findByText(/sign up first if you do not have an account/i)).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Welcome, Guest' })).not.toBeInTheDocument();
});

test('keeps user and admin signed in after refresh and restores their dashboard', async () => {
  const { unmount } = render(<App />);

  fireEvent.click(screen.getByRole('button', { name: /my account/i }));
  fireEvent.change(screen.getByPlaceholderText('you@example.com'), { target: { value: 'family@example.com' } });
  fireEvent.change(screen.getByPlaceholderText('At least 6 characters'), { target: { value: 'family-password' } });
  fireEvent.click(screen.getByRole('button', { name: /log in as user/i }));
  await waitFor(() => expect(window.localStorage.getItem('house-of-garg-session')).toContain('"role":"User"'));
  unmount();

  const userRefresh = render(<App />);
  expect(await screen.findByRole('heading', { name: 'Welcome, Guest' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Dashboard' })).toBeInTheDocument();
  userRefresh.unmount();

  window.history.replaceState({}, '', '/admin-login');
  const adminLogin = render(<App />);
  await signInAsAdmin();
  expect(window.localStorage.getItem('house-of-garg-session')).toContain('"role":"Admin"');
  adminLogin.unmount();

  await act(async () => {
    render(<App />);
    await new Promise((resolve) => window.setTimeout(resolve, 0));
  });
  expect(screen.getByRole('heading', { name: /good morning/i })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Admin dashboard' })).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Administrator sign in' })).not.toBeInTheDocument();
});

test('opens sign-in and sign-up when the guest account card is clicked', () => {
  render(<App />);

  fireEvent.click(screen.getByRole('button', { name: /Welcome, dreamer!/i }));
  expect(screen.getByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Create an account' }));
  expect(screen.getByRole('heading', { name: 'Join the dress-up club' })).toBeInTheDocument();
});

test('loads and saves the user name, email, phone, and address in the family account', async () => {
  window.localStorage.setItem('house-of-garg-users', JSON.stringify([{
    name: 'Riya Sharma',
    email: 'riya@example.com',
    phone: '9876543210',
    address: '12 Garden Road, Jaipur',
    joined: '24 Dec 2026',
    orders: 1,
    status: 'Active',
  }]));
  window.localStorage.setItem('house-of-garg-bookings', JSON.stringify([{
    id: 880,
    dressId: 1,
    dressName: 'Royal Maharaja',
    mode: 'buy',
    quantity: 1,
    total: 2499,
    customerName: 'Riya Sharma',
    customerPhone: '9876543210',
    customerEmail: 'riya@example.com',
    customerAddress: '12 Garden Road, Jaipur',
    bookingSource: 'Online',
    status: 'Confirmed',
    createdAt: '2026-12-24',
  }]));
  const { unmount } = render(<App />);

  fireEvent.click(screen.getByRole('button', { name: /my account/i }));
  fireEvent.change(screen.getByPlaceholderText('you@example.com'), { target: { value: 'riya@example.com' } });
  fireEvent.change(screen.getByPlaceholderText('At least 6 characters'), { target: { value: 'riya-password' } });
  fireEvent.click(screen.getByRole('button', { name: /log in as user/i }));

  expect(await screen.findByRole('heading', { name: 'Riya Sharma' })).toBeInTheDocument();
  expect(screen.getByText('Phone: 9876543210')).toBeInTheDocument();
  expect(screen.getByText('Address: 12 Garden Road, Jaipur')).toBeInTheDocument();
  expect(screen.getByText('1 bookings')).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Edit profile' }));
  fireEvent.change(screen.getByLabelText('Full name'), { target: { value: 'Riya Garg' } });
  fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'riya.garg@example.com' } });
  fireEvent.change(screen.getByLabelText('Phone number'), { target: { value: '9988776655' } });
  fireEvent.change(screen.getByLabelText('Address'), { target: { value: '22 Palace Road, Jaipur' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));

  expect(await screen.findByRole('heading', { name: 'Riya Garg' })).toBeInTheDocument();
  expect(screen.getByText('riya.garg@example.com')).toBeInTheDocument();
  expect(screen.getByText('Phone: 9988776655')).toBeInTheDocument();
  expect(screen.getByText('Address: 22 Palace Road, Jaipur')).toBeInTheDocument();
  expect(screen.getByText('1 bookings')).toBeInTheDocument();
  expect(window.localStorage.getItem('house-of-garg-session')).toContain('"previousEmails":["riya@example.com"]');
  expect(JSON.parse(window.localStorage.getItem('house-of-garg-users'))).toEqual([
    expect.objectContaining({ name: 'Riya Garg', email: 'riya.garg@example.com', phone: '9988776655', address: '22 Palace Road, Jaipur', orders: 1 }),
  ]);
  unmount();

  render(<App />);
  expect(await screen.findByRole('heading', { name: 'Riya Garg' })).toBeInTheDocument();
  expect(screen.getByText('Phone: 9988776655')).toBeInTheDocument();
  expect(screen.getByText('Address: 22 Palace Road, Jaipur')).toBeInTheDocument();
  expect(screen.getByText('1 bookings')).toBeInTheDocument();
});

test('allows an administrator to open the inventory and user panels', async () => {
  window.history.pushState({}, '', '/admin-login');
  render(<App />);

  expect(screen.getByRole('heading', { name: 'Administrator sign in' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /admin portal/i })).not.toBeInTheDocument();
  await signInAsAdmin('demo-password');

  expect(screen.getByRole('heading', { name: /good morning/i })).toBeInTheDocument();
  expect(screen.queryByText('Admin portal active')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /manage costumes/i }));
  expect(screen.getByRole('heading', { name: 'Costume collection' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Edit Royal Maharaja' }));
  expect(screen.getByLabelText('Rent price per day (₹)')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Buy price (₹)'), { target: { value: '2999' } });
  fireEvent.change(screen.getByLabelText('Image URL'), { target: { value: 'https://example.com/royal-maharaja.jpg' } });
  fireEvent.click(screen.getByLabelText(/Offer this costume for purchase/));
  fireEvent.change(screen.getByLabelText('Chest (cm) - S'), { target: { value: '62' } });
  fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(screen.getByText('₹2,999')).toBeInTheDocument();
  expect(JSON.parse(window.localStorage.getItem('house-of-garg-dresses'))).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: 1, isSellable: false, image: 'https://example.com/royal-maharaja.jpg' }),
  ]));

  fireEvent.click(screen.getByRole('button', { name: 'Storefront' }));
  fireEvent.click(screen.getAllByRole('button', { name: /view details & size chart/i })[0]);
  expect(screen.getByText('62 cm')).toBeInTheDocument();
  expect(screen.getByText('This costume is currently not for sale.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /^Buy/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /edit size chart & details/i }));
  expect(screen.getByRole('heading', { name: 'Edit costume' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));

  fireEvent.click(screen.getByRole('button', { name: /families & users/i }));
  expect(screen.getByRole('heading', { name: 'Families & customers' })).toBeInTheDocument();
  expect(screen.getByText('0 accounts')).toBeInTheDocument();
  expect(screen.getByText('No registered families yet.')).toBeInTheDocument();
});

test('allows admins to rename, add, and remove size chart rows and persists the changes', async () => {
  window.history.pushState({}, '', '/admin-login');
  render(<App />);

  await signInAsAdmin();
  fireEvent.click(screen.getByRole('button', { name: /manage costumes/i }));
  fireEvent.click(screen.getByRole('button', { name: 'Edit Royal Maharaja' }));

  fireEvent.change(screen.getByLabelText('Size label - S'), { target: { value: 'Small' } });
  fireEvent.click(screen.getByRole('button', { name: /add size/i }));
  fireEvent.change(screen.getByLabelText('XL age range'), { target: { value: '9–12 yrs' } });
  fireEvent.change(screen.getByLabelText('Chest (cm) - XL'), { target: { value: '72' } });
  fireEvent.change(screen.getByLabelText('Length (cm) - XL'), { target: { value: '95' } });
  fireEvent.click(screen.getByRole('button', { name: 'Remove size M' }));

  fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  await waitFor(() => {
    const savedDress = JSON.parse(window.localStorage.getItem('house-of-garg-dresses')).find((dress) => dress.id === 1);
    expect(savedDress.sizes).toEqual(['Small', 'L', 'XL']);
    expect(savedDress.sizeChart).toEqual(expect.arrayContaining([
      { size: 'Small', age: '3–5 yrs', chest: 60, length: 65 },
      { size: 'XL', age: '9–12 yrs', chest: 72, length: 95 },
    ]));
  });
});

test('allows admins to delete costumes and keeps them removed after refresh', async () => {
  window.history.pushState({}, '', '/admin-login');
  const { unmount } = render(<App />);

  await signInAsAdmin('demo-password');
  fireEvent.click(screen.getByRole('button', { name: /manage costumes/i }));
  expect(screen.getByText('Royal Maharaja')).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Delete Royal Maharaja' }));
  expect(screen.getByRole('alertdialog')).toHaveTextContent('Existing booking records will remain in your register.');
  fireEvent.click(screen.getByRole('button', { name: 'Keep costume' }));
  expect(screen.getByText('Royal Maharaja')).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Delete Royal Maharaja' }));
  fireEvent.click(screen.getByRole('button', { name: 'Delete costume' }));
  await waitFor(() => expect(screen.queryByText('Royal Maharaja')).not.toBeInTheDocument());
  expect(JSON.parse(window.localStorage.getItem('house-of-garg-deleted-dresses'))).toEqual([1]);
  unmount();

  await act(async () => {
    render(<App />);
    await new Promise((resolve) => window.setTimeout(resolve, 0));
  });
  fireEvent.click(screen.getByRole('button', { name: /manage costumes/i }));
  expect(screen.queryByText('Royal Maharaja')).not.toBeInTheDocument();
});

test('records customer contact details for admin rentals and purchases and updates rental stock', async () => {
  window.history.pushState({}, '', '/admin-login');
  render(<App />);

  await signInAsAdmin('demo-password');
  fireEvent.click(screen.getByRole('button', { name: 'Storefront' }));
  fireEvent.click(screen.getAllByRole('button', { name: /view details & size chart/i })[0]);

  expect(screen.getByText('8 pieces available for selected dates')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /confirm rental · ₹1,598/i }));
  expect(screen.getByText('Enter the customer name and phone number before confirming')).toBeInTheDocument();

  fireEvent.change(screen.getByLabelText('Customer name'), { target: { value: 'Casey Customer' } });
  fireEvent.change(screen.getByLabelText('Phone number'), { target: { value: '9876543210' } });
  fireEvent.change(screen.getByLabelText('Email address (optional)'), { target: { value: 'casey@example.com' } });
  fireEvent.change(screen.getByLabelText('Address (optional)'), { target: { value: '12 Garden Road, Jaipur' } });
  fireEvent.click(screen.getByRole('button', { name: /confirm rental · ₹1,598/i }));
  await waitFor(() => expect(screen.getByText('7 pieces available for selected dates')).toBeInTheDocument());

  fireEvent.click(screen.getByRole('button', { name: /buy ₹2,499 one-time/i }));
  fireEvent.click(screen.getByRole('button', { name: /confirm purchase · ₹2,499/i }));
  await waitFor(() => expect(JSON.parse(window.localStorage.getItem('house-of-garg-bookings'))).toHaveLength(2));
  fireEvent.click(screen.getByRole('button', { name: 'Admin dashboard' }));
  expect(screen.getAllByText('Casey Customer')).toHaveLength(3);
  expect(screen.getAllByText('9876543210')).toHaveLength(2);
  expect(screen.getAllByText('casey@example.com')).toHaveLength(3);
  expect(screen.getAllByText('In-store')).toHaveLength(2);
  expect(JSON.parse(window.localStorage.getItem('house-of-garg-users'))).toEqual([
    expect.objectContaining({ name: 'Casey Customer', phone: '9876543210', email: 'casey@example.com', address: '12 Garden Road, Jaipur', orders: 2 }),
  ]);

  fireEvent.click(screen.getByRole('button', { name: 'Families & users' }));
  const customerRow = screen.getByText('Casey Customer').closest('.user-table-row');
  expect(customerRow).toHaveTextContent('2 orders');
  fireEvent.click(customerRow.querySelector('button'));
  expect(screen.getByRole('heading', { name: 'Casey Customer' })).toBeInTheDocument();
  expect(screen.getByText('12 Garden Road, Jaipur')).toBeInTheDocument();
  expect(screen.getByText('9876543210')).toBeInTheDocument();
});

test('records walk-in rental and purchase details from the dedicated admin offline panel', async () => {
  window.history.pushState({}, '', '/admin-login');
  render(<App />);

  await signInAsAdmin();
  fireEvent.click(screen.getByRole('button', { name: 'Offline bookings' }));

  expect(screen.getByRole('heading', { name: 'Offline booking' })).toBeInTheDocument();
  expect(screen.getByText('Refundable security deposit · due back after return')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Customer name'), { target: { value: 'Walk-in Customer' } });
  fireEvent.change(screen.getByLabelText('Phone number'), { target: { value: '9123456780' } });
  fireEvent.change(screen.getByLabelText('Email address (optional)'), { target: { value: 'walkin@example.com' } });
  fireEvent.change(screen.getByLabelText('Address (optional)'), { target: { value: '10 Market Road, Jaipur' } });
  fireEvent.click(screen.getByRole('button', { name: /record rental · ₹1,598/i }));
  await waitFor(() => expect(JSON.parse(window.localStorage.getItem('house-of-garg-bookings'))).toHaveLength(1));

  let bookings = JSON.parse(window.localStorage.getItem('house-of-garg-bookings'));
  expect(bookings).toHaveLength(1);
  expect(bookings[0]).toEqual(expect.objectContaining({
    mode: 'rent',
    total: 1598,
    rentTotal: 799,
    depositAmount: 799,
    depositRefunded: false,
    bookingSource: 'In-store',
    customerName: 'Walk-in Customer',
    customerPhone: '9123456780',
    customerEmail: 'walkin@example.com',
    customerAddress: '10 Market Road, Jaipur',
  }));
  expect(JSON.parse(window.localStorage.getItem('house-of-garg-users'))).toEqual([
    expect.objectContaining({ name: 'Walk-in Customer', phone: '9123456780', email: 'walkin@example.com', orders: 1 }),
  ]);

  fireEvent.click(screen.getByRole('button', { name: /buy ₹2,499 one-time/i }));
  fireEvent.click(screen.getByRole('button', { name: /record purchase · ₹2,499/i }));
  await waitFor(() => expect(JSON.parse(window.localStorage.getItem('house-of-garg-bookings'))).toHaveLength(2));
  bookings = JSON.parse(window.localStorage.getItem('house-of-garg-bookings'));
  expect(bookings).toHaveLength(2);
  expect(bookings[0]).toEqual(expect.objectContaining({ mode: 'buy', total: 2499, bookingSource: 'In-store' }));
  expect(JSON.parse(window.localStorage.getItem('house-of-garg-users'))).toEqual([
    expect.objectContaining({ name: 'Walk-in Customer', phone: '9123456780', orders: 2 }),
  ]);
});

test('records a late return, calculates extra daily rent, refunds the deposit, and releases future availability', async () => {
  const dateAtOffset = (offset) => {
    const date = new Date();
    date.setDate(date.getDate() + offset);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  };
  window.localStorage.setItem('house-of-garg-bookings', JSON.stringify([{
    id: 123,
    dressId: 1,
    dressName: 'Royal Maharaja',
    mode: 'rent',
    quantity: 1,
    startDate: dateAtOffset(-2),
    endDate: dateAtOffset(-1),
    rentalDays: 1,
    dailyRate: 799,
    rentTotal: 799,
    depositAmount: 799,
    depositRefunded: false,
    returnStatus: 'Out',
    total: 1598,
    customerName: 'Returning Customer',
    customerPhone: '9876543210',
    customerEmail: '',
    bookingSource: 'In-store',
    createdAt: dateAtOffset(-2),
  }]));
  window.history.pushState({}, '', '/admin-login');
  render(<App />);

  await signInAsAdmin();
  expect(screen.getByText('Security deposit ₹799 · refundable')).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: /mark returned & refund/i }));

  await waitFor(() => expect(screen.getByText('Late rent +₹799')).toBeInTheDocument());
  expect(screen.getByText('Security deposit ₹799 · refunded')).toBeInTheDocument();
  expect(screen.getByText('Security deposit refund recorded')).toBeInTheDocument();
  expect(screen.getByText(/₹799 late rent due/)).toBeInTheDocument();
  expect(JSON.parse(window.localStorage.getItem('house-of-garg-bookings'))[0]).toEqual(expect.objectContaining({
    returnStatus: 'Returned',
    lateDays: 1,
    lateRentCharge: 799,
    depositRefunded: true,
    depositRefundedAt: dateAtOffset(0),
  }));

  fireEvent.click(screen.getByRole('button', { name: 'Storefront' }));
  fireEvent.click(screen.getAllByRole('button', { name: /view details & size chart/i })[0]);
  fireEvent.change(screen.getByLabelText('Rental start date'), { target: { value: dateAtOffset(1) } });
  fireEvent.change(screen.getByLabelText('Return date'), { target: { value: dateAtOffset(2) } });
  expect(screen.getByText('8 pieces available for selected dates')).toBeInTheDocument();
});

test('shows online customer rentals in the admin panel after a page reload', async () => {
  const { unmount } = render(<App />);

  fireEvent.click(screen.getByRole('button', { name: /my account/i }));
  fireEvent.change(screen.getByPlaceholderText('you@example.com'), { target: { value: 'buyer@example.com' } });
  fireEvent.change(screen.getByPlaceholderText('At least 6 characters'), { target: { value: 'buyer-password' } });
  fireEvent.click(screen.getByRole('button', { name: /log in as user/i }));
  await screen.findByRole('button', { name: 'Collection' });
  fireEvent.click(screen.getByRole('button', { name: 'Collection' }));
  fireEvent.click(screen.getAllByRole('button', { name: /view details & size chart/i })[0]);

  const startDate = new Date();
  startDate.setDate(startDate.getDate() + 1);
  const endDate = new Date(startDate);
  endDate.setDate(endDate.getDate() + 2);
  const toInputDate = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  fireEvent.change(screen.getByLabelText('Rental start date'), { target: { value: toInputDate(startDate) } });
  fireEvent.change(screen.getByLabelText('Return date'), { target: { value: toInputDate(endDate) } });
  fireEvent.change(screen.getByLabelText('Customer name'), { target: { value: 'Online Buyer' } });
  fireEvent.change(screen.getByLabelText('Phone number'), { target: { value: '9876500002' } });
  fireEvent.change(screen.getByLabelText('Address'), { target: { value: '3 Buyer Road' } });
  fireEvent.click(screen.getByRole('button', { name: /request rental · ₹2,397/i }));
  await waitFor(() => expect(JSON.parse(window.localStorage.getItem('house-of-garg-bookings'))).toHaveLength(1));

  unmount();
  window.history.replaceState({}, '', '/admin-login');
  render(<App />);
  expect(screen.getByRole('heading', { name: 'Administrator sign in' })).toBeInTheDocument();
  await signInAsAdmin();

  expect(screen.getByText('1 active orders')).toBeInTheDocument();
  expect(screen.getAllByText('buyer@example.com')).toHaveLength(2);
  expect(screen.getByText('Online')).toBeInTheDocument();
  expect(screen.getByText('₹2,397')).toBeInTheDocument();
});

test('refreshes an open admin panel when another tab adds a booking', async () => {
  window.history.pushState({}, '', '/admin-login');
  render(<App />);
  await signInAsAdmin();

  const booking = {
    id: 1,
    dressId: 1,
    dressName: 'Royal Maharaja',
    mode: 'buy',
    quantity: 1,
    startDate: null,
    endDate: null,
    rentalDays: 0,
    total: 2499,
    customerName: 'Online buyer',
    customerPhone: '',
    customerEmail: 'online@example.com',
    bookingSource: 'Online',
    createdAt: '2026-12-23',
  };
  const savedBookings = JSON.stringify([booking]);
  window.localStorage.setItem('house-of-garg-bookings', savedBookings);
  fireEvent(window, new StorageEvent('storage', { key: 'house-of-garg-bookings', newValue: savedBookings }));

  expect(screen.getByText('1 active orders')).toBeInTheDocument();
  expect(screen.getByText('online@example.com')).toBeInTheDocument();
});

test('switches between light and dark themes and remembers the selection', () => {
  window.localStorage.removeItem('house-of-garg-theme');
  const { container, unmount } = render(<App />);
  const appShell = container.querySelector('.app-shell');

  expect(appShell).toHaveAttribute('data-theme', 'dark');
  fireEvent.click(screen.getByRole('button', { name: 'Switch to light mode' }));
  expect(appShell).toHaveAttribute('data-theme', 'light');
  expect(window.localStorage.getItem('house-of-garg-theme')).toBe('light');

  unmount();
  const { container: restoredContainer } = render(<App />);
  const restoredAppShell = restoredContainer.querySelector('.app-shell');
  expect(restoredAppShell).toHaveAttribute('data-theme', 'light');
  fireEvent.click(screen.getByRole('button', { name: 'Switch to dark mode' }));
  expect(restoredAppShell).toHaveAttribute('data-theme', 'dark');
  expect(window.localStorage.getItem('house-of-garg-theme')).toBe('dark');
});

test('renders when browser storage quota is exceeded', () => {
  const setItemSpy = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    const error = new Error('The quota has been exceeded.');
    error.name = 'QuotaExceededError';
    throw error;
  });

  render(<App />);
  setItemSpy.mockRestore();

  expect(screen.getByRole('heading', { name: 'Big dreams deserve great costumes.' })).toBeInTheDocument();
  expect(screen.getByText('Browser storage is full. Some changes may not be saved on this device.')).toBeInTheDocument();
});

test('refreshes costume availability when another customer books a piece', async () => {
  jest.useFakeTimers();
  let catalogBookings = [];
  const dress = {
    id: 99,
    name: 'Shared costume',
    category: 'Adventure',
    age: '5–8 years',
    price: 500,
    buyPrice: 1500,
    rating: '5.0',
    stock: 3,
    color: 'sky',
    image: 'https://example.com/costume.png',
    sizes: ['S', 'M'],
    sizeChart: [],
  };
  global.fetch.mockImplementation(async (url) => {
    if (url === '/api/catalog') {
      return {
        ok: true,
        status: 200,
        json: async () => ({ initialized: true, dresses: [dress], bookings: catalogBookings }),
      };
    }
    return { ok: false, status: 401, json: async () => ({ message: 'Not signed in.' }) };
  });

  try {
    await act(async () => {
      render(<App />);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByText('3 pieces available to rent today')).toBeInTheDocument();
    const startDate = new Date();
    const endDate = new Date(startDate);
    endDate.setDate(endDate.getDate() + 1);
    const toDateInput = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    catalogBookings = [{
      id: 'shared-booking',
      dressId: dress.id,
      mode: 'rent',
      quantity: 1,
      startDate: toDateInput(startDate),
      endDate: toDateInput(endDate),
      status: 'Pending',
      returnStatus: 'Pending',
    }];

    await act(async () => {
      jest.advanceTimersByTime(10000);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByText('2 pieces available to rent today')).toBeInTheDocument();
  } finally {
    jest.useRealTimers();
  }
});

test('requires a verified email before completing user sign-up', async () => {
  render(<App />);

  fireEvent.click(screen.getByRole('button', { name: /my account/i }));
  fireEvent.click(screen.getByRole('button', { name: 'Create an account' }));
  fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'verified@example.com' } });
  expect(screen.getByRole('button', { name: /sign up as user/i })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: /send email verification code/i }));
  await waitFor(() => expect(screen.getByLabelText('Email verification code')).toBeInTheDocument());
  expect(global.fetch).toHaveBeenCalledWith('/api/auth/send-otp', expect.objectContaining({
    method: 'POST',
    body: JSON.stringify({ email: 'verified@example.com' }),
  }));
  fireEvent.change(screen.getByLabelText('Email verification code'), { target: { value: '123456' } });
  fireEvent.click(screen.getByRole('button', { name: 'Verify code' }));
  await waitFor(() => expect(screen.getByRole('button', { name: /sign up as user/i })).toBeEnabled());
  expect(global.fetch).toHaveBeenCalledWith('/api/auth/verify-otp', expect.objectContaining({
    method: 'POST',
    body: JSON.stringify({ email: 'verified@example.com', code: '123456' }),
  }));
  fireEvent.change(screen.getByLabelText('Your name'), { target: { value: 'Verified Family' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'family-password' } });
  fireEvent.click(screen.getByRole('button', { name: /sign up as user/i }));
  await waitFor(() => expect(screen.getByRole('heading', { name: 'Welcome, Verified' })).toBeInTheDocument());
  expect(global.fetch).toHaveBeenCalledWith('/api/auth/customer/register', expect.objectContaining({
    method: 'POST',
    body: JSON.stringify({ name: 'Verified Family', email: 'verified@example.com', password: 'family-password' }),
  }));
});

test('lets users cancel their own upcoming rental and records the deposit refund', async () => {
  const dateAtOffset = (offset) => {
    const date = new Date();
    date.setDate(date.getDate() + offset);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  };
  window.localStorage.setItem('house-of-garg-bookings', JSON.stringify([{
    id: 321,
    dressId: 1,
    dressName: 'Royal Maharaja',
    mode: 'rent',
    quantity: 1,
    startDate: dateAtOffset(2),
    endDate: dateAtOffset(3),
    rentalDays: 1,
    dailyRate: 799,
    rentTotal: 799,
    depositAmount: 799,
    depositRefunded: false,
    returnStatus: 'Out',
    total: 1598,
    customerName: 'Booking Owner',
    customerPhone: '9876500003',
    customerEmail: 'owner@example.com',
    bookingSource: 'Online',
    status: 'Confirmed',
    createdAt: dateAtOffset(0),
  }]));
  render(<App />);

  fireEvent.click(screen.getByRole('button', { name: /my account/i }));
  fireEvent.change(screen.getByPlaceholderText('you@example.com'), { target: { value: 'owner@example.com' } });
  fireEvent.change(screen.getByPlaceholderText('At least 6 characters'), { target: { value: 'owner-password' } });
  fireEvent.click(screen.getByRole('button', { name: /log in as user/i }));
  await screen.findByRole('button', { name: 'Cancel booking' });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel booking' }));

  await waitFor(() => expect(screen.getByText('Security deposit refunded · ₹799')).toBeInTheDocument());
  expect(JSON.parse(window.localStorage.getItem('house-of-garg-bookings'))[0]).toEqual(expect.objectContaining({
    status: 'Cancelled',
    cancelledBy: 'User',
    depositRefunded: true,
    depositRefundedAt: dateAtOffset(0),
  }));

  fireEvent.click(screen.getByRole('button', { name: 'Collection' }));
  fireEvent.click(screen.getAllByRole('button', { name: /view details & size chart/i })[0]);
  fireEvent.change(screen.getByLabelText('Rental start date'), { target: { value: dateAtOffset(2) } });
  fireEvent.change(screen.getByLabelText('Return date'), { target: { value: dateAtOffset(3) } });
  expect(screen.getByText('8 pieces available for selected dates')).toBeInTheDocument();
});

test('allows an administrator to cancel a user purchase', async () => {
  window.localStorage.setItem('house-of-garg-bookings', JSON.stringify([{
    id: 654,
    dressId: 1,
    dressName: 'Royal Maharaja',
    mode: 'buy',
    quantity: 1,
    total: 2499,
    customerName: 'Online Buyer',
    customerPhone: '9876500004',
    customerEmail: 'online-buyer@example.com',
    bookingSource: 'Online',
    status: 'Confirmed',
    createdAt: '2026-12-24',
  }]));
  window.history.pushState({}, '', '/admin-login');
  render(<App />);

  await signInAsAdmin();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel booking' }));

  await waitFor(() => expect(screen.getByText('0 active orders')).toBeInTheDocument());
  expect(screen.getByText(/Cancelled/)).toBeInTheDocument();
  expect(JSON.parse(window.localStorage.getItem('house-of-garg-bookings'))[0]).toEqual(expect.objectContaining({
    status: 'Cancelled',
    cancelledBy: 'Admin',
  }));
});

test('saves private family size profiles and attaches the selected profile to a rental request', async () => {
  render(<App />);
  fireEvent.click(screen.getByRole('button', { name: /my account/i }));
  fireEvent.change(screen.getByPlaceholderText('you@example.com'), { target: { value: 'family@example.com' } });
  fireEvent.change(screen.getByPlaceholderText('At least 6 characters'), { target: { value: 'family-password' } });
  fireEvent.click(screen.getByRole('button', { name: /log in as user/i }));
  await screen.findByRole('heading', { name: 'Welcome, Guest' });

  fireEvent.change(screen.getByLabelText('Profile name'), { target: { value: 'Aarav' } });
  fireEvent.change(screen.getByLabelText('Age'), { target: { value: '7' } });
  fireEvent.change(screen.getByLabelText('Height (cm)'), { target: { value: '122' } });
  fireEvent.change(screen.getByLabelText('Chest (cm)'), { target: { value: '63' } });
  fireEvent.change(screen.getByLabelText('Waist (cm)'), { target: { value: '58' } });
  fireEvent.change(screen.getByLabelText('Shoulder (cm)'), { target: { value: '30' } });
  fireEvent.change(screen.getByLabelText('Fitting notes'), { target: { value: 'Room for layers' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add size profile' }));
  expect(await screen.findByText('Aarav')).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Collection' }));
  fireEvent.click(screen.getAllByRole('button', { name: /view details & size chart/i })[0]);
  fireEvent.change(screen.getByLabelText('Saved fitting profile'), { target: { value: 'profile-1' } });
  expect(screen.getByText('Recommended size: M')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Phone number'), { target: { value: '9876543210' } });
  fireEvent.change(screen.getByLabelText('Address'), { target: { value: '1 Family Road' } });
  fireEvent.click(screen.getByRole('button', { name: /request rental/i }));

  await waitFor(() => {
    const request = global.fetch.mock.calls.find(([url]) => url === '/api/bookings');
    expect(JSON.parse(request[1].body).sizeProfileId).toBe('profile-1');
  });
  await waitFor(() => expect(window.localStorage.getItem('house-of-garg-bookings')).not.toContain('sizeProfileSnapshot'));
});

test('submits multiple school costume requirements and checks enquiry status', async () => {
  render(<App />);
  fireEvent.click(screen.getByRole('button', { name: 'School & groups' }));
  fireEvent.change(screen.getByLabelText('School / organisation'), { target: { value: 'Rainbow School' } });
  fireEvent.change(screen.getByLabelText('Contact person'), { target: { value: 'Riya Sharma' } });
  fireEvent.change(screen.getByLabelText('Phone number'), { target: { value: '9876543210' } });
  fireEvent.change(screen.getAllByLabelText('Email address')[0], { target: { value: 'riya@example.com' } });
  fireEvent.change(screen.getByLabelText('Event name'), { target: { value: 'Annual Day' } });
  const eventDate = new Date();
  eventDate.setDate(eventDate.getDate() + 10);
  const dateValue = `${eventDate.getFullYear()}-${String(eventDate.getMonth() + 1).padStart(2, '0')}-${String(eventDate.getDate()).padStart(2, '0')}`;
  fireEvent.change(screen.getByLabelText('Event date'), { target: { value: dateValue } });
  fireEvent.change(screen.getByLabelText('Participants'), { target: { value: '30' } });
  fireEvent.change(screen.getByLabelText('Delivery / pickup'), { target: { value: 'delivery' } });
  fireEvent.change(screen.getAllByLabelText('Costume')[0], { target: { value: 'Krishna' } });
  fireEvent.change(screen.getAllByLabelText('Quantity')[0], { target: { value: '10' } });
  fireEvent.click(screen.getByRole('button', { name: '+ Add costume' }));
  fireEvent.change(screen.getAllByLabelText('Costume')[1], { target: { value: 'Radha' } });
  fireEvent.change(screen.getAllByLabelText('Quantity')[1], { target: { value: '8' } });
  fireEvent.click(screen.getByRole('button', { name: 'Submit group enquiry' }));

  expect(await screen.findByText('enquiry-1')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Enquiry ID'), { target: { value: 'enquiry-1' } });
  fireEvent.change(screen.getAllByLabelText('Email address')[1], { target: { value: 'riya@example.com' } });
  fireEvent.click(screen.getByRole('button', { name: 'Check status' }));
  expect(await screen.findByText('Pending')).toBeInTheDocument();
  const submission = global.fetch.mock.calls.find(([url, options]) => url === '/api/bulk-enquiries' && options.method === 'POST');
  expect(JSON.parse(submission[1].body).requirements).toHaveLength(2);
});

test('lets an admin review pending rentals and prepare a school quotation', async () => {
  const start = new Date();
  start.setDate(start.getDate() + 3);
  const end = new Date(start);
  end.setDate(end.getDate() + 2);
  const toDate = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  window.localStorage.setItem('house-of-garg-bookings', JSON.stringify([{
    id: 'pending-rental',
    dressId: 1,
    dressName: 'Royal Maharaja',
    mode: 'rent',
    quantity: 1,
    startDate: toDate(start),
    endDate: toDate(end),
    rentalDays: 2,
    dailyRate: 799,
    total: 2397,
    status: 'Pending',
    returnStatus: 'Pending',
    customerName: 'Family',
    customerPhone: '9876543210',
    customerEmail: 'family@example.com',
  }]));
  await global.fetch('/api/bulk-enquiries', {
    method: 'POST',
    body: JSON.stringify({
      schoolName: 'Rainbow School',
      contactName: 'Riya',
      phone: '9876543210',
      email: 'riya@example.com',
      eventName: 'Annual Day',
      eventDate: toDate(start),
      participants: 10,
      fulfillment: 'pickup',
      requirements: [{ costumeName: 'Royal Maharaja', quantity: 5, ageGroup: '7-9', preferredSizes: 'M', mode: 'rent' }],
    }),
  });
  window.history.pushState({}, '', '/admin-login');
  render(<App />);
  await signInAsAdmin();
  fireEvent.click(screen.getByRole('button', { name: 'Rental calendar' }));
  expect(await screen.findByText('Family')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
  await waitFor(() => expect(screen.getByText('Rented')).toBeInTheDocument());

  fireEvent.click(screen.getByRole('button', { name: 'School & groups' }));
  await screen.findByRole('heading', { name: 'School & group enquiries' });
  fireEvent.click(await screen.findByRole('button', { name: /Rainbow School/ }));
  fireEvent.change(screen.getByLabelText('Quoted price 1'), { target: { value: '500' } });
  fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'Quotation Sent' } });
  fireEvent.change(screen.getByLabelText('Bulk discount'), { target: { value: '100' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save enquiry & quotation' }));
  await waitFor(() => expect(screen.getByText('Quotation total')).toBeInTheDocument());
  const quoteSave = global.fetch.mock.calls.filter(([url, options]) => url.includes('/api/admin/bulk-enquiries/') && options.method === 'PATCH').at(-1);
  expect(JSON.parse(quoteSave[1].body).requirements[0].quotedUnitPrice).toBe(500);
  fireEvent.click(screen.getByRole('button', { name: 'Send quotation email' }));
  await waitFor(() => expect(global.fetch).toHaveBeenCalledWith(
    '/api/admin/bulk-enquiries/enquiry-1/send-quotation',
    expect.objectContaining({ method: 'POST' }),
  ));
});
