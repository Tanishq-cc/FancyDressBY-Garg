import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import './App.css';
import { AdminBulkEnquiries, AdminRentalCalendar, RentalCalendar, SchoolGroupBookings, SizeProfiles } from './FeatureWorkflows';

const sizeMeasurements = {
  XS: { age: '2–3 yrs', chest: 56, length: 55 },
  S: { age: '3–5 yrs', chest: 60, length: 65 },
  M: { age: '5–7 yrs', chest: 64, length: 75 },
  L: { age: '7–9 yrs', chest: 68, length: 85 },
};

const createSizeChart = (sizes) => sizes.map((size) => ({ size, ...sizeMeasurements[size] }));
const formatPrice = (price) => price.toLocaleString('en-IN');
const toDateInput = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const getTodayInput = () => toDateInput(new Date());
const addDaysToInput = (dateValue, days) => {
  const date = new Date(`${dateValue}T12:00:00`);
  date.setDate(date.getDate() + days);
  return toDateInput(date);
};
const rentalDayCount = (startDate, endDate) => {
  if (!startDate || !endDate) return 1;
  const [startYear, startMonth, startDay] = startDate.split('-').map(Number);
  const [endYear, endMonth, endDay] = endDate.split('-').map(Number);
  const difference = (Date.UTC(endYear, endMonth - 1, endDay) - Date.UTC(startYear, startMonth - 1, startDay)) / 86400000;
  return Math.max(1, difference);
};
const formatDate = (dateValue) => new Date(`${dateValue}T12:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
const BOOKINGS_STORAGE_KEY = 'house-of-garg-bookings';
const USERS_STORAGE_KEY = 'house-of-garg-users';
const DRESSES_STORAGE_KEY = 'house-of-garg-dresses';
const DELETED_DRESSES_STORAGE_KEY = 'house-of-garg-deleted-dresses';
const SESSION_STORAGE_KEY = 'house-of-garg-session';
const CATALOG_REFRESH_INTERVAL_MS = 10000;
const DEFAULT_COSTUME_IMAGE = 'https://images.unsplash.com/photo-1531058020387-3be344556be6?auto=format&fit=crop&w=900&q=85';
const normalizeEmail = (email) => typeof email === 'string' ? email.trim().toLowerCase() : '';
const getCustomerKey = (customer) => (typeof customer.phone === 'string' ? customer.phone.replace(/\D/g, '') : '') || normalizeEmail(customer.email);
const isCustomerAccount = (customer) => customer
  && typeof customer.name === 'string'
  && typeof customer.email === 'string';

const saveLocalValue = (key, value) => {
  try {
    window.localStorage.setItem(key, value);
    return true;
  } catch (error) {
    if (error?.name === 'QuotaExceededError') return false;
    throw error;
  }
};

const requestApi = async (url, { body, headers = {}, ...options } = {}) => {
  const response = await fetch(url, {
    credentials: 'same-origin',
    ...options,
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  let result = {};
  try {
    result = await response.json();
  } catch {
    if (response.ok) throw new Error('The server returned a non-JSON response. The production API route may be missing or misconfigured.');
  }
  if (!response.ok) throw Object.assign(new Error(result.message || `Request failed (${response.status}).`), { status: response.status });
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    throw new Error('The server returned an invalid API response.');
  }
  return result;
};

const compressCostumeImage = (file) => new Promise((resolve, reject) => {
  if (!file.type.startsWith('image/')) {
    reject(new Error('Choose an image file to upload.'));
    return;
  }
  if (file.size > 10 * 1024 * 1024) {
    reject(new Error('Choose an image smaller than 10 MB.'));
    return;
  }

  const fileReader = new FileReader();
  fileReader.onerror = () => reject(new Error('Could not read the selected image.'));
  fileReader.onload = () => {
    const image = new Image();
    image.onerror = () => reject(new Error('Could not load the selected image.'));
    image.onload = () => {
      const scale = Math.min(1, 1200 / Math.max(image.naturalWidth, image.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const context = canvas.getContext('2d');
      if (!context) {
        reject(new Error('Your browser could not process this image.'));
        return;
      }
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      canvas.toBlob((blob) => {
        if (!blob) {
          reject(new Error('Your browser could not compress this image.'));
          return;
        }
        const compressedReader = new FileReader();
        compressedReader.onerror = () => reject(new Error('Could not save the selected image.'));
        compressedReader.onload = () => resolve(compressedReader.result);
        compressedReader.readAsDataURL(blob);
      }, 'image/webp', 0.82);
    };
    image.src = String(fileReader.result);
  };
  fileReader.readAsDataURL(file);
});

const loadCurrentUser = () => {
  const storedSession = window.localStorage.getItem(SESSION_STORAGE_KEY);
  if (!storedSession) return null;
  try {
    const user = JSON.parse(storedSession);
    if (user?.role === 'Admin' && typeof user.name === 'string' && typeof user.email === 'string') {
      return {
        name: user.name,
        email: user.email,
        role: user.role,
        phone: typeof user.phone === 'string' ? user.phone : '',
        address: typeof user.address === 'string' ? user.address : '',
        previousEmails: Array.isArray(user.previousEmails) ? user.previousEmails.filter((email) => typeof email === 'string') : [],
      };
    }
    if (user?.role === 'User') return null;
  } catch {
    window.localStorage.removeItem(SESSION_STORAGE_KEY);
    return null;
  }
  window.localStorage.removeItem(SESSION_STORAGE_KEY);
  return null;
};

const loadDresses = () => {
  const deletedDressIds = new Set(JSON.parse(window.localStorage.getItem(DELETED_DRESSES_STORAGE_KEY) || '[]'));
  const storedDresses = window.localStorage.getItem(DRESSES_STORAGE_KEY);
  if (!storedDresses) return initialDresses.filter((dress) => !deletedDressIds.has(dress.id)).map((dress) => ({ isSellable: true, ...dress }));
  const savedDresses = JSON.parse(storedDresses);
  return initialDresses.filter((dress) => !deletedDressIds.has(dress.id)).map((dress) => ({
    ...dress,
    isSellable: true,
    ...savedDresses.find((saved) => saved.id === dress.id),
  })).concat(savedDresses.filter((saved) => !deletedDressIds.has(saved.id) && !initialDresses.some((dress) => dress.id === saved.id)));
};

const loadRegisteredUsers = () => {
  const storedUsers = window.localStorage.getItem(USERS_STORAGE_KEY);
  return storedUsers ? JSON.parse(storedUsers) : [];
};

const getRentalEndDate = (booking, today) => {
  if (booking.returnStatus === 'Returned' && booking.returnedAt) return addDaysToInput(booking.returnedAt, 1);
  if (booking.returnStatus === 'Out' && booking.endDate <= today) return '9999-12-31';
  return booking.endDate;
};

const getAvailableQuantity = (dress, bookings, mode, startDate, endDate) => {
  const today = getTodayInput();
  const dressBookings = bookings.filter((booking) => String(booking.dressId) === String(dress.id)
    && !['Cancelled', 'Rejected'].includes(booking.status));
  const purchased = dressBookings.filter((booking) => booking.mode === 'buy').reduce((total, booking) => total + booking.quantity, 0);
  const rentals = dressBookings.filter((booking) => booking.mode === 'rent');
  let reservedForRent = 0;
  if (mode === 'rent') {
    reservedForRent = rentals
      .filter((booking) => booking.startDate < endDate && getRentalEndDate(booking, today) > startDate)
      .reduce((total, booking) => total + booking.quantity, 0);
  } else {
    reservedForRent = rentals.reduce((maxReserved, booking) => {
      const reservedAtStart = rentals
        .filter((rental) => rental.startDate <= booking.startDate && getRentalEndDate(rental, today) > booking.startDate)
        .reduce((total, rental) => total + rental.quantity, 0);
      return Math.max(maxReserved, reservedAtStart);
    }, 0);
  }
  return Math.max(0, dress.stock - purchased - reservedForRent);
};

const getRecommendedSize = (dress, profile) => {
  if (!dress || !profile || !Array.isArray(dress.sizeChart)) return '';
  const chest = Number(profile.chest);
  const rows = [...dress.sizeChart].filter((row) => Number.isFinite(Number(row.chest)))
    .sort((first, second) => Number(first.chest) - Number(second.chest));
  return rows.find((row) => Number(row.chest) >= chest)?.size || rows.at(-1)?.size || '';
};

const initialDresses = [
  {
    id: 1,
    name: 'Royal Maharaja',
    category: 'Royalty',
    age: '5–8 years',
    price: 799,
    buyPrice: 2499,
    rating: '4.9',
    stock: 8,
    color: 'saffron',
    image: 'https://images.unsplash.com/photo-1590736969955-71cc94901144?auto=format&fit=crop&w=900&q=85',
    sizes: ['S', 'M', 'L'],
    sizeChart: createSizeChart(['S', 'M', 'L']),
  },
  {
    id: 2,
    name: 'Enchanted Forest Fairy',
    category: 'Fantasy',
    age: '3–6 years',
    price: 649,
    buyPrice: 2199,
    rating: '4.8',
    stock: 5,
    color: 'lilac',
    image: 'https://images.unsplash.com/photo-1518837695005-2083093ee35b?auto=format&fit=crop&w=900&q=85',
    sizes: ['XS', 'S', 'M'],
    sizeChart: createSizeChart(['XS', 'S', 'M']),
  },
  {
    id: 3,
    name: 'Little Astronaut',
    category: 'Careers',
    age: '4–7 years',
    price: 599,
    buyPrice: 1999,
    rating: '4.9',
    stock: 12,
    color: 'sky',
    image: 'https://images.unsplash.com/photo-1446776811953-b23d57bd21aa?auto=format&fit=crop&w=900&q=85',
    sizes: ['S', 'M', 'L'],
    sizeChart: createSizeChart(['S', 'M', 'L']),
  },
  {
    id: 4,
    name: 'Desert Princess',
    category: 'Royalty',
    age: '5–9 years',
    price: 899,
    buyPrice: 2799,
    rating: '5.0',
    stock: 3,
    color: 'rose',
    image: 'https://images.unsplash.com/photo-1539008835657-9e8e9680c956?auto=format&fit=crop&w=900&q=85',
    sizes: ['S', 'M', 'L'],
    sizeChart: createSizeChart(['S', 'M', 'L']),
  },
  {
    id: 5,
    name: 'Brave Little Doctor',
    category: 'Careers',
    age: '3–6 years',
    price: 499,
    buyPrice: 1699,
    rating: '4.7',
    stock: 9,
    color: 'mint',
    image: 'https://images.unsplash.com/photo-1584982751601-97dcc096659c?auto=format&fit=crop&w=900&q=85',
    sizes: ['XS', 'S', 'M'],
    sizeChart: createSizeChart(['XS', 'S', 'M']),
  },
  {
    id: 6,
    name: 'Dino Explorer',
    category: 'Adventure',
    age: '4–8 years',
    price: 549,
    buyPrice: 1899,
    rating: '4.8',
    stock: 6,
    color: 'lime',
    image: 'https://images.unsplash.com/photo-1525877442103-5ddb2089b2bb?auto=format&fit=crop&w=900&q=85',
    sizes: ['S', 'M', 'L'],
    sizeChart: createSizeChart(['S', 'M', 'L']),
  },
];

const categories = ['All costumes', 'Royalty', 'Fantasy', 'Careers', 'Adventure'];

function Icon({ name, size = 20 }) {
  const paths = {
    home: <><path d="m3 10 9-7 9 7" /><path d="M5 9v11h14V9M9 20v-6h6v6" /></>,
    grid: <><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></>,
    users: <><path d="M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" /><circle cx="10" cy="7" r="4" /><path d="M20 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" /></>,
    search: <><circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" /></>,
    bag: <><path d="M5 8h14l1 13H4L5 8Z" /><path d="M9 8V6a3 3 0 0 1 6 0v2" /></>,
    heart: <path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8l1.1 1.1L12 21l7.8-7.5 1.1-1.1a5.5 5.5 0 0 0-.1-7.8Z" />,
    chart: <><path d="M4 19V5M4 19h17" /><path d="m7 15 4-4 3 2 6-7" /></>,
    calendar: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 10h18" /><path d="M8 14h.01M12 14h.01M16 14h.01M8 17h.01M12 17h.01" /></>,
    school: <><path d="m3 9 9-5 9 5-9 5-9-5Z" /><path d="M7 11v5c3 2 7 2 10 0v-5M21 9v6" /></>,
    edit: <><path d="m16 4 4 4L9 19l-5 1 1-5L16 4Z" /><path d="m14 6 4 4" /></>,
    trash: <><path d="M3 6h18M8 6V4h8v2m3 0-1 14H6L5 6" /><path d="M10 11v5m4-5v5" /></>,
    plus: <><path d="M12 5v14M5 12h14" /></>,
    close: <><path d="m18 6-12 12M6 6l12 12" /></>,
    arrow: <><path d="M5 12h14M13 6l6 6-6 6" /></>,
    lock: <><rect x="4" y="10" width="16" height="11" rx="2" /><path d="M8 10V7a4 4 0 1 1 8 0v3" /></>,
    sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42" /></>,
    moon: <path d="M20.9 13A9 9 0 0 1 11 3.1 9 9 0 1 0 20.9 13Z" />,
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}

function ThemeToggle({ theme, onToggle, className = 'theme-toggle' }) {
  const nextTheme = theme === 'dark' ? 'light' : 'dark';
  return (
    <button className={className} type="button" onClick={onToggle} aria-label={`Switch to ${nextTheme} mode`} title={`Switch to ${nextTheme} mode`}>
      <Icon name={nextTheme === 'light' ? 'sun' : 'moon'} size={17} />
      <span>{nextTheme === 'light' ? 'Light mode' : 'Dark mode'}</span>
    </button>
  );
}

function App() {
  const [theme, setTheme] = useState(() => window.localStorage.getItem('house-of-garg-theme') === 'light' ? 'light' : 'dark');
  const [dresses, setDresses] = useState(loadDresses);
  const [bookings, setBookings] = useState(() => {
    const storedBookings = window.localStorage.getItem(BOOKINGS_STORAGE_KEY);
    return storedBookings ? JSON.parse(storedBookings) : [];
  });
  const [users, setUsers] = useState(loadRegisteredUsers);
  const [currentUser, setCurrentUser] = useState(loadCurrentUser);
  const [sizeProfiles, setSizeProfiles] = useState([]);
  const [bulkEnquiries, setBulkEnquiries] = useState([]);
  const [activeView, setActiveView] = useState(() => currentUser?.role === 'Admin' ? 'overview' : currentUser?.role === 'User' ? 'account' : 'collection');
  const [selectedDressId, setSelectedDressId] = useState(null);
  const [detailOrder, setDetailOrder] = useState(() => {
    const startDate = getTodayInput();
    return { mode: 'rent', startDate, endDate: addDaysToInput(startDate, 1), quantity: 1, customerName: '', customerPhone: '', customerEmail: '', customerAddress: '', sizeProfileId: '' };
  });
  const [category, setCategory] = useState('All costumes');
  const [query, setQuery] = useState('');
  const [saved, setSaved] = useState([]);
  const [purchaseModes, setPurchaseModes] = useState({});
  const [authOpen, setAuthOpen] = useState(() => window.location.pathname === '/admin-login' && loadCurrentUser()?.role !== 'Admin');
  const [authRole, setAuthRole] = useState(() => window.location.pathname === '/admin-login' ? 'Admin' : 'User');
  const [authMode, setAuthMode] = useState('Log in');
  const [authBusy, setAuthBusy] = useState(false);
  const [modal, setModal] = useState(null);
  const [sizeChartRows, setSizeChartRows] = useState([]);
  const [costumeImageUrl, setCostumeImageUrl] = useState(DEFAULT_COSTUME_IMAGE);
  const [uploadedImage, setUploadedImage] = useState('');
  const [imageUploadBusy, setImageUploadBusy] = useState(false);
  const [customerDeleteBusy, setCustomerDeleteBusy] = useState(false);
  const [authMessage, setAuthMessage] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [emailVerified, setEmailVerified] = useState(false);
  const [otpCode, setOtpCode] = useState('');
  const [otpBusy, setOtpBusy] = useState(false);
  const [signupEmail, setSignupEmail] = useState('');
  const [notice, setNotice] = useState('');
  const persistLocalValue = useCallback((key, value) => {
    if (!saveLocalValue(key, value)) {
      setNotice('Browser storage is full. Some changes may not be saved on this device.');
      window.setTimeout(() => setNotice(''), 2800);
    }
  }, []);
  const dashboardCache = useRef({ dresses, bookings, users });
  const customerAuthRequestVersion = useRef(0);
  const restoreCustomerSessionOnMount = useRef(currentUser?.role !== 'Admin');

  useEffect(() => {
    dashboardCache.current = { dresses, bookings, users };
  }, [dresses, bookings, users]);

  useEffect(() => {
    if (modal?.type === 'dress-edit') {
      setCostumeImageUrl(modal.dress?.image || DEFAULT_COSTUME_IMAGE);
      setUploadedImage('');
    }
  }, [modal]);

  useEffect(() => {
    const syncAdminLoginRoute = () => {
      if (window.location.pathname === '/admin-login') {
        setAuthRole('Admin');
        setAuthMode('Log in');
        setAuthMessage('');
        if (currentUser?.role === 'Admin') {
          setAuthOpen(false);
          setActiveView('overview');
        } else {
          setAuthOpen(true);
          setActiveView('collection');
        }
      } else if (authOpen && authRole === 'Admin') {
        setAuthOpen(false);
        setActiveView(currentUser?.role === 'Admin' ? 'overview' : currentUser?.role === 'User' ? 'account' : 'collection');
      }
    };
    window.addEventListener('popstate', syncAdminLoginRoute);
    return () => window.removeEventListener('popstate', syncAdminLoginRoute);
  }, [authOpen, authRole, currentUser]);

  useEffect(() => {
    persistLocalValue(BOOKINGS_STORAGE_KEY, JSON.stringify(bookings.map((booking) => {
      const publicBooking = { ...booking };
      delete publicBooking.sizeProfileSnapshot;
      return publicBooking;
    })));
  }, [bookings, persistLocalValue]);

  useEffect(() => {
    persistLocalValue(DRESSES_STORAGE_KEY, JSON.stringify(dresses));
  }, [dresses, persistLocalValue]);

  useEffect(() => {
    if (currentUser) persistLocalValue(SESSION_STORAGE_KEY, JSON.stringify(currentUser));
    else window.localStorage.removeItem(SESSION_STORAGE_KEY);
  }, [currentUser, persistLocalValue]);

  useEffect(() => {
    if (!restoreCustomerSessionOnMount.current) return undefined;
    let active = true;
    const requestVersion = customerAuthRequestVersion.current;
    requestApi('/api/auth/customer/session')
      .then((result) => {
        if (!active || requestVersion !== customerAuthRequestVersion.current) return;
        if (!isCustomerAccount(result.customer)) {
          throw new Error('The API did not return a valid customer session. Check the production backend configuration.');
        }
        const { customer } = result;
        setCurrentUser({ ...customer, role: 'User' });
        setActiveView('account');
      })
      .catch((error) => {
        if (active && requestVersion === customerAuthRequestVersion.current && error.status !== 401) {
          showNotice(`Could not restore your account session: ${error.message}`);
        }
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    persistLocalValue(USERS_STORAGE_KEY, JSON.stringify(users));
  }, [users, persistLocalValue]);

  useEffect(() => {
    if (currentUser?.role !== 'User') {
      setSizeProfiles([]);
      return undefined;
    }
    let active = true;
    requestApi('/api/customer/size-profiles')
      .then(({ profiles }) => {
        if (active && Array.isArray(profiles)) setSizeProfiles(profiles);
      })
      .catch((error) => {
        if (active) showNotice(`Could not load your size profiles: ${error.message}`);
      });
    return () => { active = false; };
  }, [currentUser?.role, currentUser?.email]);

  useEffect(() => {
    if (currentUser?.role !== 'Admin' || activeView !== 'bulk-enquiries') return undefined;
    let active = true;
    requestApi('/api/admin/bulk-enquiries')
      .then(({ enquiries }) => {
        if (active && Array.isArray(enquiries)) setBulkEnquiries(enquiries);
      })
      .catch((error) => {
        if (active) showNotice(`Could not load group enquiries: ${error.message}`);
      });
    return () => { active = false; };
  }, [currentUser?.role, activeView]);

  useEffect(() => {
    const syncBookings = (event) => {
      if (event.key === BOOKINGS_STORAGE_KEY) {
        setBookings(event.newValue ? JSON.parse(event.newValue) : []);
      }
    };
    window.addEventListener('storage', syncBookings);
    return () => window.removeEventListener('storage', syncBookings);
  }, []);

  useEffect(() => {
    const syncUsers = (event) => {
      if (event.key === USERS_STORAGE_KEY) {
        const registeredUsers = event.newValue ? JSON.parse(event.newValue) : [];
        setUsers(registeredUsers);
      }
    };
    window.addEventListener('storage', syncUsers);
    return () => window.removeEventListener('storage', syncUsers);
  }, []);

  const filteredDresses = useMemo(() => dresses.filter((dress) => {
    const matchesCategory = category === 'All costumes' || dress.category === category;
    const matchesQuery = `${dress.name} ${dress.category}`.toLowerCase().includes(query.toLowerCase());
    return matchesCategory && matchesQuery;
  }), [category, dresses, query]);

  const showNotice = (message) => {
    setNotice(message);
    window.setTimeout(() => setNotice(''), 2800);
  };

  const applyDashboard = (snapshot) => {
    if (!snapshot.initialized) return;
    setDresses(snapshot.dresses);
    setBookings(snapshot.bookings);
    setUsers(snapshot.users);
  };

  const loadAdminDashboard = async (bootstrapIfEmpty = false) => {
    let snapshot = await requestApi('/api/admin/dashboard');
    if (!snapshot.initialized && bootstrapIfEmpty) {
      snapshot = await requestApi('/api/admin/bootstrap', {
        method: 'POST',
        body: { dresses, bookings, users },
      });
    }
    return snapshot;
  };

  useEffect(() => {
    let active = true;
    const synchronizeStore = async () => {
      try {
        if (currentUser?.role === 'Admin') {
          await requestApi('/api/auth/admin/session');
          let snapshot = await requestApi('/api/admin/dashboard');
          if (!snapshot.initialized) {
            snapshot = await requestApi('/api/admin/bootstrap', {
              method: 'POST',
              body: dashboardCache.current,
            });
          }
          if (active && snapshot.initialized) {
            setDresses(snapshot.dresses);
            setBookings(snapshot.bookings);
            setUsers(snapshot.users);
          }
          return;
        }
        const catalog = await requestApi('/api/catalog');
        if (active && catalog.initialized) {
          setDresses(catalog.dresses);
          setBookings((localBookings) => catalog.bookings.map((booking) => ({
            ...localBookings.find((item) => String(item.id) === String(booking.id)),
            ...booking,
          })));
        }
      } catch (error) {
        if (!active) return;
        if (currentUser?.role === 'Admin') {
          setCurrentUser(null);
          setActiveView('collection');
          if (window.location.pathname === '/admin-login') {
            setAuthOpen(true);
            setAuthRole('Admin');
            setAuthMessage('Your admin session expired. Sign in again.');
          }
        } else {
          setNotice(`Shared store could not be loaded: ${error.message}`);
        }
      }
    };
    synchronizeStore();
    return () => { active = false; };
  }, [currentUser?.role]);

  useEffect(() => {
    if (currentUser?.role === 'Admin') return undefined;
    let active = true;
    let refreshing = false;
    const syncCatalog = async () => {
      if (refreshing || document.visibilityState === 'hidden') return;
      refreshing = true;
      try {
        const catalog = await requestApi('/api/catalog');
        if (active && catalog.initialized) {
          setDresses(catalog.dresses);
          setBookings((localBookings) => catalog.bookings.map((booking) => ({
            ...localBookings.find((item) => String(item.id) === String(booking.id)),
            ...booking,
          })));
        }
      } catch (error) {
        if (active) setNotice(`Shared store could not be refreshed: ${error.message}`);
      } finally {
        refreshing = false;
      }
    };
    const interval = window.setInterval(syncCatalog, CATALOG_REFRESH_INTERVAL_MS);
    window.addEventListener('focus', syncCatalog);
    document.addEventListener('visibilitychange', syncCatalog);
    return () => {
      active = false;
      window.clearInterval(interval);
      window.removeEventListener('focus', syncCatalog);
      document.removeEventListener('visibilitychange', syncCatalog);
    };
  }, [currentUser?.role]);

  const toggleTheme = () => {
    const nextTheme = theme === 'dark' ? 'light' : 'dark';
    persistLocalValue('house-of-garg-theme', nextTheme);
    setTheme(nextTheme);
  };

  const openAuth = (role = 'User') => {
    if (role === 'Admin' && window.location.pathname !== '/admin-login') {
      window.history.pushState(null, '', '/admin-login');
    }
    setAuthRole(role);
    setAuthMode('Log in');
    setAuthMessage('');
    setOtpSent(false);
    setEmailVerified(false);
    setOtpCode('');
    setSignupEmail('');
    setAuthOpen(true);
  };

  const closeAuth = () => {
    if (window.location.pathname === '/admin-login') {
      window.history.replaceState(null, '', '/');
    }
    setAuthOpen(false);
    setActiveView(currentUser?.role === 'Admin' ? 'overview' : currentUser?.role === 'User' ? 'account' : 'collection');
  };

  const handleSignOut = async () => {
    customerAuthRequestVersion.current += 1;
    const wasAdmin = currentUser?.role === 'Admin';
    const wasCustomer = currentUser?.role === 'User';
    let logoutError = '';
    if (wasAdmin || wasCustomer) {
      try {
        await requestApi(wasAdmin ? '/api/auth/admin/logout' : '/api/auth/customer/logout', { method: 'POST' });
      } catch (error) {
        logoutError = error.message;
      }
    }
    setCurrentUser(null);
    setActiveView('collection');
    if (wasAdmin) openAuth('Admin');
    showNotice(logoutError ? `Could not close the admin session: ${logoutError}` : 'You have been signed out');
  };

  const handleAuth = async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const email = String(form.get('email') || '').trim().toLowerCase();
    const password = String(form.get('password') || '');
    const name = String(form.get('name') || (authRole === 'Admin' ? 'Store Admin' : '')).trim();
    if (authMode === 'Sign up' && authRole === 'User' && !emailVerified) {
      setAuthMessage('Verify your email address before creating your account.');
      return;
    }
    customerAuthRequestVersion.current += 1;
    setAuthBusy(true);
    setAuthMessage('');
    let signedInUser;
    let newCustomer;
    try {
      if (authRole === 'Admin') {
        const { admin } = await requestApi('/api/auth/admin/login', {
          method: 'POST',
          body: { email, password },
        });
        if (!admin || admin.role !== 'Admin' || typeof admin.name !== 'string' || typeof admin.email !== 'string') {
          throw new Error('The API did not return a valid administrator session. Check the production backend configuration.');
        }
        await requestApi('/api/auth/customer/logout', { method: 'POST' });
        const snapshot = await loadAdminDashboard(true);
        applyDashboard(snapshot);
        signedInUser = admin;
      } else {
        if (authMode === 'Sign up') {
          const result = await requestApi('/api/auth/customer/register', {
            method: 'POST',
            body: { name, email, password },
          });
          newCustomer = result.customer;
          if (!isCustomerAccount(newCustomer)) {
            throw new Error('The API did not return a valid customer account. Check the production backend configuration.');
          }
          signedInUser = { ...newCustomer, role: 'User' };
        } else {
          const result = await requestApi('/api/auth/customer/login', {
            method: 'POST',
            body: { email, password },
          });
          if (!isCustomerAccount(result.customer)) {
            throw new Error('The API did not return a valid customer account. Check the production backend configuration.');
          }
          signedInUser = { ...result.customer, role: 'User' };
        }
      }
    } catch (error) {
      setAuthMessage(error.message);
      setAuthBusy(false);
      return;
    }

    setCurrentUser(signedInUser);
    if (authRole === 'User' && authMode === 'Sign up') {
      setUsers((items) => [newCustomer, ...items.filter((item) => normalizeEmail(item.email) !== email)]);
    }
    setAuthOpen(false);
    setActiveView(authRole === 'Admin' ? 'overview' : 'account');
    showNotice(`${authMode === 'Sign up' ? 'Account created' : 'Welcome back'}, ${signedInUser.name}!`);
    setAuthBusy(false);
  };

  const handleProfileSave = async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const name = String(form.get('name') || '').trim();
    const email = String(form.get('email') || '').trim().toLowerCase();
    const phone = String(form.get('phone') || '').trim();
    const address = String(form.get('address') || '').trim();

    if (users.some((user) => normalizeEmail(user.email) === email && normalizeEmail(user.email) !== normalizeEmail(currentUser.email))) {
      showNotice('That email address is already associated with another account');
      return;
    }

    try {
      const { customer } = await requestApi('/api/auth/customer/profile', {
        method: 'PUT',
        body: { name, email, phone, address },
      });
      if (!isCustomerAccount(customer)) {
        throw new Error('The API did not return valid customer details. Check the production backend configuration.');
      }
      setCurrentUser({ ...customer, role: 'User' });
      setUsers((items) => [customer, ...items.filter((user) =>
        normalizeEmail(user.email) !== normalizeEmail(currentUser.email)
        && normalizeEmail(user.email) !== email)]);
      setModal(null);
      showNotice('Profile details updated');
    } catch (error) {
      showNotice(error.message);
    }
  };

  const saveSizeProfile = async (profile, profileId) => {
    try {
      const result = await requestApi(profileId
        ? `/api/customer/size-profiles/${encodeURIComponent(profileId)}`
        : '/api/customer/size-profiles', {
        method: profileId ? 'PUT' : 'POST',
        body: profile,
      });
      setSizeProfiles((items) => profileId
        ? items.map((item) => item.id === profileId ? result.profile : item)
        : [...items, result.profile]);
      showNotice(profileId ? 'Size profile updated' : 'Size profile saved');
      return true;
    } catch (error) {
      showNotice(error.message);
      return false;
    }
  };

  const deleteSizeProfile = async (profileId) => {
    try {
      await requestApi(`/api/customer/size-profiles/${encodeURIComponent(profileId)}`, { method: 'DELETE' });
      setSizeProfiles((items) => items.filter((profile) => profile.id !== profileId));
      setDetailOrder((order) => order.sizeProfileId === profileId ? { ...order, sizeProfileId: '' } : order);
      showNotice('Size profile deleted');
    } catch (error) {
      showNotice(error.message);
    }
  };

  const submitSchoolEnquiry = async (enquiry) => {
    try {
      const result = await requestApi('/api/bulk-enquiries', { method: 'POST', body: enquiry });
      showNotice('Your group enquiry was submitted');
      return result;
    } catch (error) {
      throw new Error(error.message);
    }
  };

  const lookupSchoolEnquiry = async ({ id, email }) => requestApi(
    `/api/bulk-enquiries/${encodeURIComponent(id)}?email=${encodeURIComponent(email.trim().toLowerCase())}`,
  );

  const saveBulkEnquiry = async (enquiryId, fields) => {
    try {
      const { enquiry } = await requestApi(`/api/admin/bulk-enquiries/${encodeURIComponent(enquiryId)}`, {
        method: 'PATCH',
        body: fields,
      });
      setBulkEnquiries((items) => items.map((item) => item.id === enquiryId ? enquiry : item));
      showNotice('Enquiry and quotation saved');
    } catch (error) {
      showNotice(error.message);
    }
  };

  const sendBulkQuotation = async (enquiryId) => {
    try {
      const { enquiry } = await requestApi(`/api/admin/bulk-enquiries/${encodeURIComponent(enquiryId)}/send-quotation`, {
        method: 'POST',
        body: {},
      });
      setBulkEnquiries((items) => items.map((item) => item.id === enquiryId ? enquiry : item));
      showNotice('Quotation emailed to the organisation contact');
    } catch (error) {
      showNotice(error.message);
    }
  };

  const convertBulkEnquiry = async (enquiryId) => {
    try {
      const result = await requestApi(`/api/admin/bulk-enquiries/${encodeURIComponent(enquiryId)}/convert`, {
        method: 'POST',
        body: {},
      });
      setBookings((items) => [...result.bookings, ...items.filter((item) =>
        !result.bookings.some((booking) => String(booking.id) === String(item.id)))]);
      setBulkEnquiries((items) => items.map((item) => item.id === enquiryId ? { ...item, status: 'Processing' } : item));
      try {
        applyDashboard(await loadAdminDashboard());
        const { enquiries } = await requestApi('/api/admin/bulk-enquiries');
        setBulkEnquiries(enquiries);
      } catch (refreshError) {
        showNotice(`Group bookings created, but the dashboard did not refresh: ${refreshError.message}`);
        return;
      }
      showNotice('Group enquiry converted to bookings');
    } catch (error) {
      showNotice(error.message);
    }
  };

  const handleRentalAction = async (bookingId, action, fields = {}) => {
    try {
      const result = await requestApi(`/api/admin/bookings/${encodeURIComponent(bookingId)}`, {
        method: 'PATCH',
        body: { action, ...fields },
      });
      setBookings((items) => items.map((item) => String(item.id) === String(bookingId) ? result.booking : item));
      if (action === 'damage') {
        try {
          applyDashboard(await loadAdminDashboard());
        } catch (refreshError) {
          showNotice(`Damage recorded, but inventory did not refresh: ${refreshError.message}`);
          return;
        }
      }
      showNotice({
        approve: 'Rental approved and inventory reserved',
        reject: 'Rental request rejected',
        return: 'Costume return recorded',
        damage: 'Damaged costume recorded and removed from available stock',
        extend: 'Rental extension saved',
        modify: 'Rental booking updated',
        cancel: 'Rental booking cancelled',
      }[action] || 'Rental booking updated');
    } catch (error) {
      showNotice(error.message);
    }
  };

  const requestEmailOtp = async () => {
    const email = signupEmail.trim().toLowerCase();
    if (!email) {
      setAuthMessage('Enter your email address first.');
      return;
    }
    setOtpBusy(true);
    setAuthMessage('');
    try {
      const response = await fetch('/api/auth/send-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Could not send the verification code.');
      setOtpSent(true);
      setEmailVerified(false);
      setOtpCode('');
      setAuthMessage('');
    } catch (error) {
      setAuthMessage(error.message || 'Email verification service is unavailable.');
    } finally {
      setOtpBusy(false);
    }
  };

  const verifyEmailOtp = async () => {
    setOtpBusy(true);
    setAuthMessage('');
    try {
      const response = await fetch('/api/auth/verify-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: signupEmail.trim().toLowerCase(), code: otpCode }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Email verification failed.');
      setEmailVerified(true);
      setAuthMessage('');
    } catch (error) {
      setEmailVerified(false);
      setAuthMessage(error.message || 'Email verification service is unavailable.');
    } finally {
      setOtpBusy(false);
    }
  };

  const toggleSaved = (id) => {
    setSaved((items) => items.includes(id) ? items.filter((item) => item !== id) : [...items, id]);
  };

  const openDressDetails = (dress, mode = purchaseModes[dress.id] || 'rent') => {
    setSelectedDressId(dress.id);
    const startDate = getTodayInput();
    setDetailOrder({ mode: mode === 'buy' && dress.isSellable === false ? 'rent' : mode, startDate, endDate: addDaysToInput(startDate, 1), quantity: 1, customerName: currentUser?.role === 'User' ? currentUser.name : '', customerPhone: currentUser?.role === 'User' ? currentUser.phone || '' : '', customerEmail: currentUser?.role === 'User' ? currentUser.email : '', customerAddress: currentUser?.role === 'User' ? currentUser.address || '' : '', sizeProfileId: '' });
    setActiveView('dress-detail');
  };

  const openOfflineDashboard = () => {
    setSelectedDressId(dresses[0]?.id || null);
    const startDate = getTodayInput();
    setDetailOrder({ mode: 'rent', startDate, endDate: addDaysToInput(startDate, 1), quantity: 1, customerName: '', customerPhone: '', customerEmail: '', customerAddress: '' });
    setActiveView('offline');
  };

  const handleCostumeImageUpload = async (event) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    setImageUploadBusy(true);
    try {
      setUploadedImage(await compressCostumeImage(file));
    } catch (error) {
      input.value = '';
      showNotice(error.message);
    } finally {
      setImageUploadBusy(false);
    }
  };

  const deleteCostume = async () => {
    const dress = modal?.dress;
    if (!dress) return;
    try {
      await requestApi(`/api/admin/costumes/${encodeURIComponent(dress.id)}`, { method: 'DELETE' });
    } catch (error) {
      showNotice(error.message);
      return;
    }
    const deletedDressIds = new Set(JSON.parse(window.localStorage.getItem(DELETED_DRESSES_STORAGE_KEY) || '[]'));
    deletedDressIds.add(dress.id);
    persistLocalValue(DELETED_DRESSES_STORAGE_KEY, JSON.stringify([...deletedDressIds]));
    setDresses((items) => items.filter((item) => item.id !== dress.id));
    if (selectedDressId === dress.id) {
      setSelectedDressId(null);
      if (activeView === 'dress-detail') setActiveView('dresses');
    }
    setModal(null);
    showNotice(`${dress.name} was removed from the collection`);
  };

  const deleteCustomer = async () => {
    const customer = modal?.customer;
    if (!customer || customerDeleteBusy) return;
    const identifier = customer.id || customer.email || customer.phone;
    if (!identifier) {
      showNotice('This customer has no saved ID, email, or phone number and cannot be deleted.');
      return;
    }
    setCustomerDeleteBusy(true);
    try {
      const result = await requestApi(`/api/admin/customers/${encodeURIComponent(identifier)}`, { method: 'DELETE' });
      if (!result.dashboard?.initialized) throw new Error('Customer was deleted, but the admin register could not be refreshed.');
      applyDashboard(result.dashboard);
      setModal(null);
      showNotice(`${customer.name} and their booking history were deleted.`);
    } catch (error) {
      showNotice(error.message);
    } finally {
      setCustomerDeleteBusy(false);
    }
  };

  const openDressEditor = (dress = null) => {
    const chart = Array.isArray(dress?.sizeChart) && dress.sizeChart.length > 0
      ? dress.sizeChart
      : createSizeChart(dress?.sizes?.length ? dress.sizes : ['S', 'M', 'L']);
    setSizeChartRows(chart.map((row) => ({
      size: String(row.size || ''),
      age: row.age || '',
      chest: row.chest ?? '',
      length: row.length ?? '',
    })));
    setModal({ type: 'dress-edit', ...(dress ? { dress } : {}) });
  };

  const updateSizeChartRow = (index, field, value) => {
    setSizeChartRows((rows) => rows.map((row, rowIndex) => rowIndex === index ? { ...row, [field]: value } : row));
  };

  const addSizeChartRow = () => {
    setSizeChartRows((rows) => {
      const standardSizes = ['XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL'];
      const existing = new Set(rows.map((row) => String(row.size).trim().toUpperCase()));
      const lastStandardIndex = Math.max(...rows.map((row) => standardSizes.indexOf(String(row.size).trim().toUpperCase())));
      let size = lastStandardIndex >= 0 && lastStandardIndex < standardSizes.length - 1
        ? standardSizes[lastStandardIndex + 1]
        : `Size ${rows.length + 1}`;
      let fallbackIndex = rows.length + 1;
      while (existing.has(size.toUpperCase())) {
        fallbackIndex += 1;
        size = `Size ${fallbackIndex}`;
      }
      return [...rows, { size, age: '', chest: '', length: '' }];
    });
  };

  const removeSizeChartRow = (index) => {
    setSizeChartRows((rows) => rows.length > 1 ? rows.filter((_, rowIndex) => rowIndex !== index) : rows);
  };

  const handleDressSave = async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const sizeChart = sizeChartRows.map((row) => ({
      size: row.size.trim(),
      age: row.age.trim(),
      chest: Number(row.chest),
      length: Number(row.length),
    }));
    const sizeNames = sizeChart.map(({ size }) => size.toLocaleLowerCase());
    if (sizeNames.some((size) => !size) || new Set(sizeNames).size !== sizeNames.length) {
      showNotice('Enter a unique name for every size.');
      return;
    }
    const data = {
      name: form.get('name'),
      category: form.get('category'),
      age: form.get('age'),
      price: Number(form.get('price')),
      buyPrice: Number(form.get('buyPrice')),
      stock: Number(form.get('stock')),
      isSellable: form.get('isSellable') === 'on',
      image: uploadedImage || String(form.get('imageUrl') || '').trim() || modal.dress?.image || DEFAULT_COSTUME_IMAGE,
      sizes: sizeChart.map(({ size }) => size),
      sizeChart,
    };
    const newCostume = !modal.dress;
    const costume = {
      id: modal.dress?.id || Date.now(),
      ...data,
      ...(newCostume ? {
        rating: 'New',
        color: 'sky',
      } : {}),
    };
    try {
      const saved = modal.dress
        ? await requestApi(`/api/admin/costumes/${encodeURIComponent(costume.id)}`, { method: 'PUT', body: costume })
        : await requestApi('/api/admin/costumes', { method: 'POST', body: costume });
      setDresses((items) => modal.dress
        ? items.map((item) => item.id === costume.id ? saved.dress : item)
        : [...items, saved.dress]);
      setModal(null);
      showNotice(newCostume ? 'New costume added to collection' : 'Costume details updated');
    } catch (error) {
      showNotice(error.message);
    }
  };

  const selectedDress = dresses.find((dress) => dress.id === selectedDressId);
  const rentalDays = rentalDayCount(detailOrder.startDate, detailOrder.endDate);
  const availableQuantity = selectedDress
    ? getAvailableQuantity(selectedDress, bookings, detailOrder.mode, detailOrder.startDate, detailOrder.endDate)
    : 0;
  const updateDetailOrder = (updates) => {
    setDetailOrder((order) => {
      const nextOrder = { ...order, ...updates };
      if (updates.startDate && nextOrder.endDate <= nextOrder.startDate) {
        nextOrder.endDate = addDaysToInput(nextOrder.startDate, 1);
      }
      const nextAvailability = selectedDress
        ? getAvailableQuantity(selectedDress, bookings, nextOrder.mode, nextOrder.startDate, nextOrder.endDate)
        : 0;
      nextOrder.quantity = Math.min(nextOrder.quantity, Math.max(1, nextAvailability));
      return nextOrder;
    });
  };
  const detailRentTotal = selectedDress && detailOrder.mode === 'rent'
    ? selectedDress.price * rentalDays * detailOrder.quantity
    : 0;
  const detailDeposit = selectedDress && detailOrder.mode === 'rent'
    ? selectedDress.price * detailOrder.quantity
    : 0;
  const detailTotal = selectedDress
    ? detailOrder.mode === 'rent'
      ? detailRentTotal + detailDeposit
      : selectedDress.buyPrice * detailOrder.quantity
    : 0;

  const canCancelBooking = (booking) => {
    if (!currentUser || ['Cancelled', 'Rejected'].includes(booking.status) || ['Returned', 'Damaged'].includes(booking.returnStatus)) return false;
    if (booking.mode === 'rent' && booking.startDate <= getTodayInput()) return false;
    if (currentUser.role === 'Admin') return true;
    return currentUser.role === 'User'
      && booking.bookingSource === 'Online'
      && [currentUser.email, ...(currentUser.previousEmails || [])]
        .map(normalizeEmail)
        .filter(Boolean)
        .some((email) => normalizeEmail(booking.customerEmail) === email);
  };

  const cancelBooking = async (bookingId) => {
    const booking = bookings.find((item) => item.id === bookingId);
    if (!booking || !canCancelBooking(booking)) {
      showNotice('This booking can no longer be cancelled from this account');
      return;
    }

    try {
      const result = currentUser.role === 'Admin'
        ? await requestApi(`/api/admin/bookings/${encodeURIComponent(bookingId)}`, { method: 'PATCH', body: { action: 'cancel' } })
        : await requestApi(`/api/bookings/${encodeURIComponent(bookingId)}/cancel`, { method: 'POST', body: { email: booking.customerEmail } });
      setBookings((items) => items.map((item) => item.id === bookingId ? result.booking : item));
      const depositAmount = booking.mode === 'rent' ? booking.depositAmount || 0 : 0;
      showNotice(depositAmount > 0
        ? `Booking cancelled · ₹${formatPrice(depositAmount)} security deposit refund recorded`
        : 'Booking cancelled');
    } catch (error) {
      showNotice(error.message);
    }
  };

  const confirmDetailBooking = async () => {
    const customerName = detailOrder.customerName.trim();
    const customerPhone = detailOrder.customerPhone.trim();
    const customerEmail = normalizeEmail(detailOrder.customerEmail);
    const customerAddress = detailOrder.customerAddress.trim();
    if (!customerName || !customerPhone
      || (currentUser?.role !== 'Admin' && (!customerEmail || !customerAddress))) {
      showNotice(currentUser?.role === 'Admin'
        ? 'Enter the customer name and phone number before confirming'
        : 'Enter your name, phone, email, and address before confirming');
      return;
    }
    if (detailOrder.mode === 'buy' && selectedDress?.isSellable === false) {
      showNotice('This costume is not currently available for purchase');
      return;
    }
    if (detailOrder.mode === 'rent' && (!detailOrder.startDate || !detailOrder.endDate || detailOrder.startDate < getTodayInput() || detailOrder.endDate <= detailOrder.startDate)) {
      showNotice('Choose a valid rental start date and return date');
      return;
    }
    if (!selectedDress || availableQuantity < 1 || detailOrder.quantity > availableQuantity) {
      showNotice('Not enough pieces are available for those dates');
      return;
    }

    const booking = {
      dressId: selectedDress.id,
      mode: detailOrder.mode,
      quantity: detailOrder.quantity,
      startDate: detailOrder.mode === 'rent' ? detailOrder.startDate : null,
      endDate: detailOrder.mode === 'rent' ? detailOrder.endDate : null,
      customerName,
      customerPhone,
      customerEmail,
      customerAddress,
      ...(currentUser?.role === 'User' && detailOrder.sizeProfileId ? { sizeProfileId: detailOrder.sizeProfileId } : {}),
    };
    try {
      const result = await requestApi(currentUser?.role === 'Admin' ? '/api/admin/bookings' : '/api/bookings', {
        method: 'POST',
        body: booking,
      });
      setBookings((items) => [result.booking, ...items.filter((item) => String(item.id) !== String(result.booking.id))]);
      if (result.customer) {
        setUsers((items) => {
          const existing = items.find((item) => getCustomerKey(item) === getCustomerKey(result.customer)
            || (result.customer.email && normalizeEmail(item.email) === normalizeEmail(result.customer.email)));
          return existing
            ? items.map((item) => getCustomerKey(item) === getCustomerKey(existing) ? result.customer : item)
            : [result.customer, ...items];
        });
      }
      if (currentUser?.role === 'User') {
        setCurrentUser((user) => ({ ...user, name: customerName, email: customerEmail, phone: customerPhone, address: customerAddress }));
      }
      showNotice(`${result.booking.status === 'Pending' ? 'Rental request sent' : detailOrder.mode === 'rent' ? 'Rental confirmed' : 'Purchase saved'} · ₹${formatPrice(result.booking.total)}`);
    } catch (error) {
      showNotice(error.message);
    }
  };

  const markRentalReturned = async (bookingId) => {
    const booking = bookings.find((item) => item.id === bookingId);
    if (!booking || booking.mode !== 'rent' || booking.returnStatus === 'Returned' || booking.status === 'Cancelled') return;

    if (booking.startDate > getTodayInput()) {
      showNotice(`This rental starts on ${formatDate(booking.startDate)}`);
      return;
    }

    try {
      const result = await requestApi(`/api/admin/bookings/${encodeURIComponent(bookingId)}`, {
        method: 'PATCH',
        body: { action: 'return' },
      });
      setBookings((items) => items.map((item) => item.id === bookingId ? result.booking : item));
      const returnNotice = ['Return recorded'];
      if (result.booking.depositAmount > 0) returnNotice.push(`₹${formatPrice(result.booking.depositAmount)} deposit refund marked`);
      if (result.booking.lateRentCharge > 0) returnNotice.push(`₹${formatPrice(result.booking.lateRentCharge)} late rent due`);
      showNotice(returnNotice.join(' · '));
    } catch (error) {
      showNotice(error.message);
    }
  };

  const navItem = (view, icon, label) => (
    <button className={`nav-item ${activeView === view || (view === 'collection' && activeView === 'dress-detail') ? 'active' : ''}`} aria-label={label} title={label} onClick={() => view === 'offline' ? openOfflineDashboard() : setActiveView(view)} key={view}>
      <Icon name={icon} size={19} /><span>{label}</span>
      {view === 'saved' && saved.length > 0 && <span className="nav-count">{saved.length}</span>}
    </button>
  );

  const renderDressCard = (dress) => {
    const purchaseMode = dress.isSellable === false ? 'rent' : purchaseModes[dress.id] || 'rent';
    const shownPrice = purchaseMode === 'rent' ? dress.price : dress.buyPrice;
    const rentalStart = getTodayInput();
    const availableToRent = getAvailableQuantity(dress, bookings, 'rent', rentalStart, addDaysToInput(rentalStart, 1));
    return (
    <article className="dress-card" key={dress.id}>
      <div className={`dress-image ${dress.color}`}>
        <img src={dress.image} alt={dress.name} />
        <span className="category-tag">{dress.category}</span>
        <button className={`favorite-button ${saved.includes(dress.id) ? 'is-saved' : ''}`} onClick={() => toggleSaved(dress.id)} aria-label={saved.includes(dress.id) ? 'Remove from saved costumes' : 'Save costume'}>
          <Icon name="heart" size={18} />
        </button>
        <button className="size-overlay" onClick={() => openDressDetails(dress)}>View details & size chart <Icon name="arrow" size={15} /></button>
      </div>
      <div className="dress-info">
        <div className="dress-title-row"><h3><button className="dress-name-button" onClick={() => openDressDetails(dress)}>{dress.name}</button></h3><span className="rating">★ {dress.rating}</span></div>
        <p className="dress-age">{dress.age} <span>·</span> Sizes {dress.sizes.join(', ')}</p>
        <p className={`dress-rental-stock ${availableToRent === 0 ? 'unavailable' : ''}`}><span aria-hidden="true" />{availableToRent} {availableToRent === 1 ? 'piece' : 'pieces'} available to rent today</p>
        <div className="purchase-switch" role="group" aria-label={`${dress.name} purchase option`}>
          {['rent', ...(dress.isSellable === false ? [] : ['buy'])].map((mode) => <button key={mode} className={purchaseMode === mode ? 'selected' : ''} aria-pressed={purchaseMode === mode} onClick={() => setPurchaseModes((items) => ({ ...items, [dress.id]: mode }))}>{mode === 'rent' ? 'Rent' : 'Buy'}</button>)}
        </div>
        <div className="dress-bottom">
          <strong>₹{formatPrice(shownPrice)}<small>{purchaseMode === 'rent' ? ' / day' : ' one-time'}</small></strong>
          <div className="card-actions">
            <button className="text-button" onClick={() => openDressDetails(dress)}>View details</button>
            <button className="book-button" onClick={() => openDressDetails(dress, purchaseMode)}>Book</button>
          </div>
        </div>
      </div>
    </article>
    );
  };

  const renderCollection = () => {
    const displayedDresses = activeView === 'saved' ? filteredDresses.filter((dress) => saved.includes(dress.id)) : filteredDresses;
    return (
      <>
      <section className="welcome-strip">
        <div><p className="eyebrow">A LITTLE MAGIC, EVERY DAY</p><h1>Big dreams deserve<br /><em>great costumes.</em></h1><p className="hero-copy">Find the perfect look for their next big adventure.</p>
          <button className="primary-button" onClick={() => document.getElementById('collection-grid')?.scrollIntoView({ behavior: 'smooth' })}>Explore collection <Icon name="arrow" size={17} /></button>
        </div>
        <div className="hero-art" aria-label="Children's dress-up costume illustration">
          <div className="hero-sun"></div><div className="hero-star star-one">✦</div><div className="hero-star star-two">✧</div>
          <img src="https://images.unsplash.com/photo-1531058020387-3be344556be6?auto=format&fit=crop&w=900&q=85" alt="Colorful celebration" />
          <div className="hero-caption"><span className="caption-icon">✷</span><span><b>Made for make-believe</b><small>Little looks, big memories</small></span></div>
        </div>
        <div className="hero-index">01 <span>/</span> 03</div>
      </section>

      <section className="collection-section" id="collection-grid">
        <div className="section-heading">
          <div><p className="eyebrow">THE DRESS-UP EDIT</p><h2>{activeView === 'saved' ? 'Your saved looks' : 'Find their next look'}</h2></div>
          <span className="collection-count">{activeView === 'saved' ? saved.length : filteredDresses.length} lovely looks</span>
        </div>
        <div className="filters-row">
          <div className="category-filters">{categories.map((item) => <button key={item} className={`filter-chip ${category === item ? 'selected' : ''}`} onClick={() => setCategory(item)}>{item}</button>)}</div>
          <label className="search-field"><Icon name="search" size={18} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Find a costume..." aria-label="Search costumes" /></label>
        </div>
        <div className="dress-grid" id="dress-grid">
          {displayedDresses.map(renderDressCard)}
        </div>
        {displayedDresses.length === 0 && activeView === 'saved' && saved.length > 0 && <div className="empty-state"><span>✦</span><h3>No saved looks match</h3><p>Try a different search or category.</p></div>}
        {displayedDresses.length === 0 && activeView === 'saved' && saved.length === 0 && <div className="empty-state"><span>♡</span><h3>Your favorites will live here</h3><p>Tap the heart on a costume to save it for later.</p></div>}
        {displayedDresses.length === 0 && activeView !== 'saved' && <div className="empty-state"><span>✦</span><h3>No looks found just yet</h3><p>Try a different search or category.</p></div>}
      </section>
      </>
    );
  };

  const renderUserDashboard = () => {
    const savedDresses = dresses.filter((dress) => saved.includes(dress.id));
    const userEmails = [currentUser.email, ...(currentUser.previousEmails || [])].map(normalizeEmail).filter(Boolean);
    const registeredProfile = users.find((user) => normalizeEmail(user.email) && userEmails.includes(normalizeEmail(user.email)));
    const profile = {
      ...currentUser,
      name: currentUser.name === 'Guest' ? registeredProfile?.name || currentUser.name : currentUser.name,
      phone: currentUser.phone || registeredProfile?.phone || '',
      address: currentUser.address || registeredProfile?.address || '',
    };
    const userBookings = bookings.filter((booking) => userEmails.includes(normalizeEmail(booking.customerEmail)));
    return (
      <div className="user-dashboard">
        <div className="admin-heading">
          <div><p className="eyebrow">YOUR HOUSE OF GARG</p><h1>Welcome, {profile.name?.split(' ')[0] || 'Dreamer'}</h1><p>Your personal space for costumes, favorites, and little adventures.</p></div>
          <button className="primary-button" onClick={() => setActiveView('collection')}>Explore costumes <Icon name="arrow" size={16} /></button>
        </div>
        <div className="user-portal-grid">
          <section className="user-account-card panel-card">
            <div className="user-account-avatar">{profile.name?.slice(0, 1) || 'G'}</div>
            <div className="user-account-copy"><p className="eyebrow">FAMILY ACCOUNT</p><h2>{profile.name}</h2><span>{profile.email}</span><span className="account-contact-line">Phone: {profile.phone || 'Not added'}</span><span className="account-contact-line">Address: {profile.address || 'Not added'}</span></div>
            <div className="account-divider"></div>
            <div className="account-foot"><span>Saved looks</span><b>{savedDresses.length}</b><button className="text-button" onClick={() => setModal({ type: 'user-profile', profile })}>Edit profile</button><button className="text-button" onClick={() => setActiveView('saved')}>View favorites <Icon name="arrow" size={14} /></button></div>
          </section>
          <section className="user-next-step panel-card">
            <span className="next-step-icon">✦</span>
            <p className="eyebrow">MAKE A LITTLE MAGIC</p>
            <h2>Find their next favorite look.</h2>
            <p>Browse costumes, check the size chart, and compare rental or purchase prices.</p>
            <button className="text-button" onClick={() => setActiveView('collection')}>Browse the collection <Icon name="arrow" size={14} /></button>
          </section>
        </div>
        <section className="customer-bookings panel-card">
          <div className="panel-heading"><div><p className="eyebrow">YOUR ORDER HISTORY</p><h2>Bookings</h2></div><span className="collection-count">{userBookings.length} bookings</span></div>
          {userBookings.length === 0
            ? <p className="booking-empty">Your confirmed costume rentals and purchases will show here.</p>
            : userBookings.map((booking) => <div className="customer-booking-row" key={booking.id}>
              <div className="customer-booking-name"><b>{booking.dressName}</b><span>{booking.mode === 'rent' ? 'Rental' : 'Purchase'} · Qty {booking.quantity}</span>{booking.mode === 'rent' && <span>{booking.depositRefunded ? `Security deposit refunded · ₹${formatPrice(booking.depositAmount || 0)}` : `Refundable security deposit · ₹${formatPrice(booking.depositAmount || 0)}`}</span>}{booking.status === 'Pending' && <span className="booking-pending-label">Awaiting admin approval · inventory reserved</span>}{booking.status === 'Rejected' && <span className="booking-cancelled-label">Request rejected</span>}{booking.status === 'Cancelled' && <span className="booking-cancelled-label">Cancelled · {formatDate(booking.cancelledAt)}</span>}{booking.mode === 'rent' && booking.status === 'Confirmed' && booking.returnStatus === 'Out' && booking.endDate < getTodayInput() && <span className="booking-overdue-label">Overdue · return due {formatDate(booking.endDate)}</span>}</div>
              <span className="customer-booking-dates">{booking.mode === 'rent' ? `${formatDate(booking.startDate)} – ${formatDate(booking.endDate)}` : `Purchased ${formatDate(booking.createdAt)}`}</span>
              <div className="customer-booking-total"><b>₹{formatPrice(booking.total)}</b>{booking.lateRentCharge > 0 && <span>Late rent +₹{formatPrice(booking.lateRentCharge)}</span>}</div>
              {canCancelBooking(booking) && <button className="cancel-booking-button" onClick={() => cancelBooking(booking.id)}>Cancel booking</button>}
            </div>)}
        </section>
        <SizeProfiles profiles={sizeProfiles} onSave={saveSizeProfile} onDelete={deleteSizeProfile} />
        {savedDresses.length > 0 && <section className="user-saved-section"><div className="section-heading"><div><p className="eyebrow">KEPT CLOSE</p><h2>Your saved looks</h2></div><button className="text-button" onClick={() => setActiveView('saved')}>See all <Icon name="arrow" size={14} /></button></div><div className="dress-grid">{savedDresses.slice(0, 3).map(renderDressCard)}</div></section>}
      </div>
    );
  };

  const renderAuthPage = () => (
    <section className={`auth-page ${authRole === 'Admin' ? 'admin-auth-page' : 'user-auth-page'}`}>
      <button className="auth-return" onClick={closeAuth}>← Back to House of Garg</button>
      <ThemeToggle theme={theme} onToggle={toggleTheme} className="auth-theme-toggle" />
      <div className="auth-page-card">
        <img className="auth-page-emblem" src={`${process.env.PUBLIC_URL}/house-of-garg-emblem.png`} alt="House of Garg emblem" />
        <img className="auth-page-wordmark" src={`${process.env.PUBLIC_URL}/house-of-garg-wordmark.png`} alt="House of Garg — Fancy Dress & Costumes" />
        <p className="eyebrow">{authRole === 'Admin' ? 'PRIVATE ADMIN PORTAL' : 'YOUR FAMILY ACCOUNT'}</p>
        <h1>{authMode === 'Sign up' ? authRole === 'Admin' ? 'Create admin account' : 'Join the dress-up club' : authRole === 'Admin' ? 'Administrator sign in' : 'Welcome back'}</h1>
        <p className="auth-page-copy">{authRole === 'Admin' ? 'Sign in to manage costumes, prices, size charts, and customer accounts.' : 'Sign in to save favorite looks and find a costume for your next occasion.'}</p>
        <form onSubmit={handleAuth}>
          {authMode === 'Sign up' && <label className="form-label">Your name<input required name="name" placeholder="e.g. Riya Sharma" /></label>}
          <label className="form-label">Email address<input required type="email" name="email" placeholder="you@example.com" value={signupEmail} onChange={(event) => {
            setSignupEmail(event.target.value);
            if (authRole === 'User' && authMode === 'Sign up') {
              setOtpSent(false);
              setEmailVerified(false);
              setOtpCode('');
              setAuthMessage('');
            }
          }} /></label>
          {authRole === 'User' && authMode === 'Sign up' && <div className="email-verification">
            {!emailVerified
              ? <button className="secondary-button" type="button" onClick={requestEmailOtp} disabled={otpBusy}>{otpBusy ? 'Please wait…' : otpSent ? 'Resend verification code' : 'Send email verification code'}</button>
              : <p className="email-verified-note">✓ Email address verified</p>}
            {otpSent && !emailVerified && <p className="otp-sent-note">A six-digit code was sent to {signupEmail}.</p>}
            {otpSent && !emailVerified && <div className="otp-entry">
              <label className="form-label">Six-digit email code<input aria-label="Email verification code" inputMode="numeric" autoComplete="one-time-code" maxLength="6" value={otpCode} onChange={(event) => setOtpCode(event.target.value.replace(/\D/g, ''))} /></label>
              <button className="text-button" type="button" onClick={verifyEmailOtp} disabled={otpBusy || otpCode.length !== 6}>{otpBusy ? 'Checking…' : 'Verify code'}</button>
            </div>}
          </div>}
          <label className="form-label">Password<input required type="password" name="password" minLength={authRole === 'Admin' ? 12 : 6} placeholder={authRole === 'Admin' ? 'Administrator password' : 'At least 6 characters'} /></label>
          {authRole === 'Admin' && <p className="demo-hint"><Icon name="lock" size={14} /> Administrator access is verified by the server.</p>}
          {authMessage && <p className="form-error">{authMessage}</p>}
          <button className="primary-button auth-submit" type="submit" disabled={authBusy || (authRole === 'User' && authMode === 'Sign up' && !emailVerified)}>{authBusy ? 'Please wait…' : `${authMode} as ${authRole}`} <Icon name="arrow" size={16} /></button>
        </form>
        {authRole === 'Admin'
          ? <p className="auth-switch">Admin login is configured by the store owner.</p>
          : <p className="auth-switch">{authMode === 'Log in' ? 'New to the dress-up club?' : 'Already have an account?'} <button onClick={() => { setAuthMode(authMode === 'Log in' ? 'Sign up' : 'Log in'); setAuthMessage(''); setOtpSent(false); setEmailVerified(false); setOtpCode(''); setSignupEmail(''); }}>{authMode === 'Log in' ? 'Create an account' : 'Log in'}</button></p>}
        {authRole === 'Admin' && <p className="auth-security-note"><Icon name="lock" size={14} /> This portal is reserved for store administrators.</p>}
      </div>
    </section>
  );

  const renderDressDetails = () => {
    if (!selectedDress) return renderCollection();
    const selectedProfile = sizeProfiles.find((profile) => profile.id === detailOrder.sizeProfileId);
    const recommendedSize = getRecommendedSize(selectedDress, selectedProfile);

    return (
      <section className="detail-page">
        <button className="detail-back" onClick={() => setActiveView('collection')}>← Back to collection</button>
        <div className="detail-layout">
          <div className="detail-information">
            <div className={`detail-image ${selectedDress.color}`}>
              <img src={selectedDress.image} alt={selectedDress.name} />
              <span className="category-tag">{selectedDress.category}</span>
            </div>
            <section className="detail-size-panel panel-card">
              <div className="detail-section-title">
                <div><p className="eyebrow">THE JUST-RIGHT FIT</p><h2>Size chart</h2></div>
                <span>Measurements in cm</span>
              </div>
              <p className="detail-size-copy">Compare with a well-fitting outfit for the best match.</p>
              <div className="size-chart">
                <div className="size-chart-head"><span>Size</span><span>Age</span><span>Chest</span><span>Length</span></div>
                {selectedDress.sizeChart.map((row) => <div key={row.size}><b>{row.size}</b><span>{row.age}</span><span>{row.chest} cm</span><span>{row.length} cm</span></div>)}
              </div>
              {currentUser?.role === 'Admin' && <button className="text-button edit-chart-button" onClick={() => openDressEditor(selectedDress)}><Icon name="edit" size={15} /> Edit size chart & details</button>}
              <div className="size-tip"><span>✦</span><p><b>Between sizes?</b><br />We recommend sizing up for extra wiggle room.</p></div>
            </section>
          </div>
          <aside className="detail-order-panel panel-card">
            {currentUser?.role === 'Admin' && <button className="detail-admin-edit" onClick={() => openDressEditor(selectedDress)}><Icon name="edit" size={15} /> Edit costume</button>}
            <p className="eyebrow">{selectedDress.category.toUpperCase()} · COSTUME DETAILS</p>
            <h1>{selectedDress.name}</h1>
            <div className="detail-rating">★ {selectedDress.rating} <span>·</span> {selectedDress.age}</div>
            <p className="detail-description">Available in sizes {selectedDress.sizes.join(', ')}. Check the size chart and choose the option that suits your occasion.</p>
            <p className={`detail-availability ${availableQuantity === 0 ? 'unavailable' : ''}`}>{availableQuantity > 0 ? `${availableQuantity} ${availableQuantity === 1 ? 'piece' : 'pieces'} available ${detailOrder.mode === 'rent' ? 'for selected dates' : 'to purchase'}` : 'Unavailable for selected dates'}</p>
            {selectedDress.isSellable === false && <p className="detail-availability sale-disabled-note">This costume is currently not for sale.</p>}
            <div className={`detail-mode-switch ${selectedDress.isSellable === false ? 'single-option' : ''}`} role="group" aria-label="Booking option">
              <button type="button" className={detailOrder.mode === 'rent' ? 'selected' : ''} aria-pressed={detailOrder.mode === 'rent'} onClick={() => { updateDetailOrder({ mode: 'rent' }); setPurchaseModes((items) => ({ ...items, [selectedDress.id]: 'rent' })); }}>
                <span>Rent</span><b>₹{formatPrice(selectedDress.price)} <small>/ day</small></b>
              </button>
              {selectedDress.isSellable !== false && <button type="button" className={detailOrder.mode === 'buy' ? 'selected' : ''} aria-pressed={detailOrder.mode === 'buy'} onClick={() => { updateDetailOrder({ mode: 'buy' }); setPurchaseModes((items) => ({ ...items, [selectedDress.id]: 'buy' })); }}>
                <span>Buy</span><b>₹{formatPrice(selectedDress.buyPrice)} <small>one-time</small></b>
              </button>}
            </div>
            {detailOrder.mode === 'rent' && <div className="detail-date-fields">
              <label className="form-label">Rental start date<input type="date" min={getTodayInput()} value={detailOrder.startDate} onChange={(event) => updateDetailOrder({ startDate: event.target.value })} /></label>
              <label className="form-label">Return date<input type="date" min={addDaysToInput(detailOrder.startDate, 1)} value={detailOrder.endDate} onChange={(event) => updateDetailOrder({ endDate: event.target.value })} /></label>
            </div>}
            {detailOrder.mode === 'rent' && currentUser?.role !== 'Admin' && <RentalCalendar
              dress={selectedDress}
              bookings={bookings}
              startDate={detailOrder.startDate}
              endDate={detailOrder.endDate}
              quantity={detailOrder.quantity}
              onSelectDate={(key, value) => updateDetailOrder({ [key === 'start' ? 'startDate' : 'endDate']: value })}
            />}
            {currentUser?.role === 'User' && <section className="booking-size-profile">
              <label className="form-label">Saved fitting profile<select value={detailOrder.sizeProfileId || ''} onChange={(event) => updateDetailOrder({ sizeProfileId: event.target.value })}>
                <option value="">Choose later / no saved profile</option>
                {sizeProfiles.map((profile) => <option value={profile.id} key={profile.id}>{profile.name} · chest {profile.chest} cm</option>)}
              </select></label>
              {sizeProfiles.length === 0 && <button type="button" className="text-button" onClick={() => setActiveView('account')}>Create a size profile in My Account <Icon name="arrow" size={14} /></button>}
              {selectedProfile && <p className="size-recommendation"><b>Recommended size: {recommendedSize || 'Ask our team'}</b><span>Based on {selectedProfile.name}’s {selectedProfile.chest} cm chest measurement.</span></p>}
            </section>}
            <section className="admin-customer-fields checkout-customer-fields" aria-label="Customer details">
              <p className="eyebrow">CUSTOMER DETAILS</p>
              <label className="form-label">Customer name<input autoComplete="name" required value={detailOrder.customerName} onChange={(event) => updateDetailOrder({ customerName: event.target.value })} /></label>
              <label className="form-label">Phone number<input autoComplete="tel" type="tel" required value={detailOrder.customerPhone} onChange={(event) => updateDetailOrder({ customerPhone: event.target.value })} /></label>
              <label className="form-label">Email address{currentUser?.role === 'Admin' ? ' (optional)' : ''}{currentUser?.role === 'User' ? <input autoComplete="email" type="email" required readOnly value={detailOrder.customerEmail} /> : <input autoComplete="email" type="email" required={currentUser?.role !== 'Admin'} value={detailOrder.customerEmail} onChange={(event) => updateDetailOrder({ customerEmail: event.target.value })} />}</label>
              <label className="form-label">Address{currentUser?.role === 'Admin' ? ' (optional)' : ''}<textarea autoComplete="street-address" rows="2" required={currentUser?.role !== 'Admin'} value={detailOrder.customerAddress} onChange={(event) => updateDetailOrder({ customerAddress: event.target.value })} /></label>
            </section>
            <div className="detail-order-fields">
              <label className="form-label">Quantity<input type="number" min="1" max={Math.max(1, availableQuantity)} value={detailOrder.quantity} onChange={(event) => updateDetailOrder({ quantity: Math.min(Math.max(1, availableQuantity), Math.max(1, Number(event.target.value) || 1)) })} /></label>
            </div>
            <section className="detail-bill">
              <p className="eyebrow">PRICE DETAILS</p>
              {detailOrder.mode === 'rent' && <div className="bill-line"><span>Rental period</span><b>{formatDate(detailOrder.startDate)} – {formatDate(detailOrder.endDate)}</b></div>}
              {detailOrder.mode === 'rent' && <div className="bill-line"><span>Daily rate per piece</span><b>₹{formatPrice(selectedDress.price)} / day</b></div>}
              <div className="bill-line"><span>{detailOrder.mode === 'rent' ? `Rent · ₹${formatPrice(selectedDress.price)} × ${rentalDays} ${rentalDays === 1 ? 'day' : 'days'} × ${detailOrder.quantity}` : `Buy · ₹${formatPrice(selectedDress.buyPrice)} × ${detailOrder.quantity}`}</span><b>₹{formatPrice(detailOrder.mode === 'rent' ? detailRentTotal : detailTotal)}</b></div>
              {detailOrder.mode === 'rent' &&               <div className="bill-line"><span>Refundable security deposit · one-day rent × {detailOrder.quantity}</span><b>₹{formatPrice(detailDeposit)}</b></div>}
              <div className="bill-line subtotal-line"><span>Subtotal</span><b>₹{formatPrice(detailTotal)}</b></div>
              <div className="bill-line total-line"><b>Total to pay</b><strong>₹{formatPrice(detailTotal)}</strong></div>
              <small>{detailOrder.mode === 'rent' ? 'Rent covers booked days and is non-refundable. The security deposit is refunded after the costume is returned.' : 'Delivery and applicable taxes are not included.'}</small>
            </section>
            <button className="primary-button detail-confirm" disabled={availableQuantity < 1 || (detailOrder.mode === 'buy' && selectedDress.isSellable === false)} onClick={confirmDetailBooking}>{detailOrder.mode === 'rent' ? currentUser?.role === 'Admin' ? 'Confirm rental' : 'Request rental' : 'Confirm purchase'} · ₹{formatPrice(detailTotal)}</button>
            <p className="detail-estimate-note">{detailOrder.mode === 'rent' ? currentUser?.role === 'Admin' ? 'This in-store rental is confirmed immediately and added to inventory.' : 'Your request reserves the selected inventory while the store reviews it. The admin will confirm or reject it.' : 'The purchase will be recorded immediately in your booking history.'}</p>
          </aside>
        </div>
      </section>
    );
  };

  const renderOfflineDashboard = () => (
    <div className="admin-content offline-dashboard">
      <div className="admin-heading">
        <div><p className="eyebrow">IN-STORE REGISTER</p><h1>Offline booking</h1><p>Record a walk-in rental or purchase and add the customer to your register.</p></div>
        <span className="collection-count">{bookings.filter((booking) => booking.bookingSource === 'In-store').length} in-store orders</span>
      </div>
      <div className="offline-booking-layout">
        <section className="panel-card offline-booking-form">
          <div className="panel-heading"><div><p className="eyebrow">CUSTOMER & COSTUME</p><h2>New in-store order</h2></div></div>
          <label className="form-label">Costume
            <select aria-label="Offline costume" value={selectedDressId || ''} onChange={(event) => {
              const nextDress = dresses.find((dress) => dress.id === Number(event.target.value));
              setSelectedDressId(Number(event.target.value));
              setDetailOrder((order) => ({ ...order, mode: nextDress?.isSellable === false && order.mode === 'buy' ? 'rent' : order.mode, quantity: 1 }));
            }}>
              {dresses.map((dress) => <option key={dress.id} value={dress.id}>{dress.name}</option>)}
            </select>
          </label>
          <div className={`detail-mode-switch ${selectedDress?.isSellable === false ? 'single-option' : ''}`} role="group" aria-label="Offline order type">
            <button type="button" className={detailOrder.mode === 'rent' ? 'selected' : ''} aria-pressed={detailOrder.mode === 'rent'} onClick={() => updateDetailOrder({ mode: 'rent' })}>
              <span>Rent</span><b>₹{formatPrice(selectedDress?.price || 0)} <small>/ day</small></b>
            </button>
            {selectedDress?.isSellable !== false && <button type="button" className={detailOrder.mode === 'buy' ? 'selected' : ''} aria-pressed={detailOrder.mode === 'buy'} onClick={() => updateDetailOrder({ mode: 'buy' })}>
              <span>Buy</span><b>₹{formatPrice(selectedDress?.buyPrice || 0)} <small>one-time</small></b>
            </button>}
          </div>
          {detailOrder.mode === 'rent' && <div className="detail-date-fields">
            <label className="form-label">Rental start date<input type="date" min={getTodayInput()} value={detailOrder.startDate} onChange={(event) => updateDetailOrder({ startDate: event.target.value })} /></label>
            <label className="form-label">Return date<input type="date" min={addDaysToInput(detailOrder.startDate, 1)} value={detailOrder.endDate} onChange={(event) => updateDetailOrder({ endDate: event.target.value })} /></label>
          </div>}
          <div className="admin-customer-fields offline-customer-fields">
            <p className="eyebrow">CUSTOMER DETAILS</p>
            <label className="form-label">Customer name<input autoComplete="name" required value={detailOrder.customerName} onChange={(event) => updateDetailOrder({ customerName: event.target.value })} /></label>
            <label className="form-label">Phone number<input autoComplete="tel" type="tel" required value={detailOrder.customerPhone} onChange={(event) => updateDetailOrder({ customerPhone: event.target.value })} /></label>
            <label className="form-label">Email address (optional)<input autoComplete="email" type="email" value={detailOrder.customerEmail} onChange={(event) => updateDetailOrder({ customerEmail: event.target.value })} /></label>
            <label className="form-label">Address (optional)<textarea autoComplete="street-address" rows="2" value={detailOrder.customerAddress} onChange={(event) => updateDetailOrder({ customerAddress: event.target.value })} /></label>
          </div>
          <div className="offline-order-bottom">
            <label className="form-label">Quantity<input type="number" min="1" max={Math.max(1, availableQuantity)} value={detailOrder.quantity} onChange={(event) => updateDetailOrder({ quantity: Math.min(Math.max(1, availableQuantity), Math.max(1, Number(event.target.value) || 1)) })} /></label>
            <span className={`detail-availability ${availableQuantity === 0 ? 'unavailable' : ''}`}>{availableQuantity} {availableQuantity === 1 ? 'piece' : 'pieces'} available {detailOrder.mode === 'rent' ? 'for selected dates' : 'to sell'}</span>
          </div>
        </section>
        <aside className="panel-card offline-bill-panel">
          <p className="eyebrow">IN-STORE BILL</p>
          <h2>{selectedDress?.name || 'Choose a costume'}</h2>
          {detailOrder.mode === 'rent' && <div className="bill-line"><span>Rental period</span><b>{formatDate(detailOrder.startDate)} – {formatDate(detailOrder.endDate)}</b></div>}
          <div className="bill-line"><span>{detailOrder.mode === 'rent' ? `Rent · ₹${formatPrice(selectedDress?.price || 0)} × ${rentalDays} ${rentalDays === 1 ? 'day' : 'days'} × ${detailOrder.quantity}` : `Buy · ₹${formatPrice(selectedDress?.buyPrice || 0)} × ${detailOrder.quantity}`}</span><b>₹{formatPrice(detailOrder.mode === 'rent' ? detailRentTotal : detailTotal)}</b></div>
          {detailOrder.mode === 'rent' && <div className="bill-line"><span>Refundable security deposit · due back after return</span><b>₹{formatPrice(detailDeposit)}</b></div>}
          <div className="bill-line total-line"><b>Total collected</b><strong>₹{formatPrice(detailTotal)}</strong></div>
          <p className="offline-deposit-note">{detailOrder.mode === 'rent'
            ? 'The security deposit is held separately from rent and refunded when the admin records the costume return. Late rental days are charged at the daily rate.'
            : 'Purchase is a one-time charge.'}</p>
          <button className="primary-button detail-confirm" disabled={!selectedDress || availableQuantity < 1 || (detailOrder.mode === 'buy' && selectedDress.isSellable === false)} onClick={confirmDetailBooking}>
            Record {detailOrder.mode === 'rent' ? 'rental' : 'purchase'} · ₹{formatPrice(detailTotal)}
          </button>
          <p className="detail-estimate-note">The order and customer contact details will be saved to the admin register.</p>
        </aside>
      </div>
    </div>
  );

  const renderAdminOverview = () => (
    <div className="admin-content">
      <div className="admin-heading"><div><p className="eyebrow">YOUR STORE AT A GLANCE</p><h1>Good morning, {currentUser?.name?.split(' ')[0] || 'Admin'} <span>✦</span></h1><p>Here’s what’s happening at House of Garg.</p></div><div className="admin-heading-actions"><button className="secondary-button" onClick={openOfflineDashboard}>Record offline order</button><button className="primary-button" onClick={() => openDressEditor()}><Icon name="plus" size={17} /> Add a costume</button></div></div>
      <div className="stat-grid">
        <div className="stat-card"><span className="stat-label">Total costumes</span><strong>{dresses.length}</strong><span className="stat-note"><i className="stat-dot peach"></i>Across {new Set(dresses.map((item) => item.category)).size} categories</span><div className="stat-icon peach-bg"><Icon name="grid" size={20} /></div></div>
        <div className="stat-card"><span className="stat-label">Registered families</span><strong>{users.length}</strong><span className="stat-note"><i className="stat-dot green"></i>Customer register</span><div className="stat-icon green-bg"><Icon name="users" size={20} /></div></div>
        <div className="stat-card"><span className="stat-label">Costumes to watch</span><strong>{dresses.filter((item) => item.stock < 5).length}</strong><span className="stat-note">Running low on availability</span><div className="stat-icon violet-bg"><Icon name="bag" size={20} /></div></div>
        <div className="stat-card"><span className="stat-label">Confirmed bookings</span><strong>{bookings.filter((booking) => booking.status === 'Confirmed').length}</strong><span className="stat-note">{bookings.filter((booking) => booking.status === 'Pending').length} rental requests pending</span><div className="stat-icon violet-bg"><Icon name="bag" size={20} /></div></div>
      </div>
      <div className="admin-columns">
        <section className="panel-card inventory-panel"><div className="panel-heading"><div><p className="eyebrow">KEEP IT FRESH</p><h2>Costume collection</h2></div><button className="text-button" onClick={() => setActiveView('dresses')}>View all <Icon name="arrow" size={15} /></button></div>
          {dresses.slice(0, 4).map((dress) => <div className="inventory-row" key={dress.id}><img src={dress.image} alt="" /><div className="inventory-name"><b>{dress.name}</b><span>{dress.category}</span></div><span className="inventory-stock">{dress.stock} available</span><button className="icon-button" onClick={() => openDressEditor(dress)} aria-label={`Edit ${dress.name}`}><Icon name="edit" size={17} /></button></div>)}
        </section>
        <section className="panel-card user-panel"><div className="panel-heading"><div><p className="eyebrow">YOUR COMMUNITY</p><h2>Recent families</h2></div><button className="text-button" onClick={() => setActiveView('users')}>See all <Icon name="arrow" size={15} /></button></div>
          {users.slice(0, 4).map((user, index) => <div className="user-row" key={getCustomerKey(user)}><div className={`user-avatar avatar-${index}`}>{user.name.split(' ').map((part) => part[0]).join('')}</div><div className="inventory-name"><b>{user.name}</b><span>{user.email || user.phone}</span></div><span className="order-count">{user.orders} orders</span></div>)}
        </section>
      </div>
      <section className="admin-bookings-panel panel-card">
        <div className="panel-heading"><div><p className="eyebrow">STORE ACTIVITY</p><h2>Recent bookings</h2></div><span className="collection-count">{bookings.filter((booking) => !['Cancelled', 'Rejected'].includes(booking.status)).length} active orders</span></div>
        {bookings.length === 0
          ? <p className="booking-empty">Confirmed rental dates and purchase bills will appear here.</p>
          : <><div className="booking-table-head"><span>Customer</span><span>Costume</span><span>Type & dates</span><span>Qty</span><span>Bill & security deposit</span><span>Return</span></div>
            {bookings.map((booking) => <div className="booking-table-row" key={booking.id}>
              <div className="booking-customer"><b>{booking.customerName}</b><small>{booking.bookingSource || 'Online'}</small>{booking.customerPhone && <small>{booking.customerPhone}</small>}{booking.customerEmail && <small>{booking.customerEmail}</small>}</div><b>{booking.dressName}</b>
              <div className="booking-type-cell"><span>{booking.mode === 'rent' ? `Rent · ${formatDate(booking.startDate)} – ${formatDate(booking.endDate)}` : `Buy · ${formatDate(booking.createdAt)}`}</span>{booking.mode === 'rent' && <small>₹{formatPrice(booking.dailyRate || 0)} × {booking.rentalDays} {booking.rentalDays === 1 ? 'day' : 'days'}</small>}</div>
              <span>{booking.quantity}</span>
              <div className="booking-total-cell"><strong>₹{formatPrice(booking.total)}</strong>{booking.mode === 'rent' && <small>Security deposit ₹{formatPrice(booking.depositAmount || 0)} · {booking.depositRefunded ? 'refunded' : 'refundable'}</small>}{booking.lateRentCharge > 0 && <small>Late rent +₹{formatPrice(booking.lateRentCharge)}</small>}</div>
              <div className="booking-actions">
                {booking.status === 'Cancelled' || booking.status === 'Rejected'
                  ? <div className="booking-return-status cancelled"><span>{booking.status === 'Rejected' ? 'Rejected' : `Cancelled ${formatDate(booking.cancelledAt)}`}</span>{booking.depositRefunded && <small>Security deposit refund recorded</small>}</div>
                  : booking.status === 'Pending'
                    ? <div className="booking-return-status"><span>Awaiting approval</span><button className="return-booking-button" onClick={() => handleRentalAction(booking.id, 'approve')}>Approve rental</button><button className="cancel-booking-button" onClick={() => handleRentalAction(booking.id, 'reject')}>Reject request</button></div>
                    : booking.mode === 'rent'
                      ? booking.returnStatus === 'Returned'
                        ? <div className="booking-return-status"><span>Returned {formatDate(booking.returnedAt)}</span>{booking.depositRefunded && <small>Security deposit refund recorded</small>}</div>
                        : booking.returnStatus === 'Damaged'
                          ? <div className="booking-return-status cancelled"><span>Damaged · {formatDate(booking.damagedAt)}</span></div>
                          : booking.returnStatus === 'Out'
                            ? <button className="return-booking-button" onClick={() => markRentalReturned(booking.id)}>Mark returned & refund deposit</button>
                            : <span>{booking.status}</span>
                      : <span>—</span>}
                {canCancelBooking(booking) && <button className="cancel-booking-button" onClick={() => cancelBooking(booking.id)}>Cancel booking</button>}
              </div>
            </div>)}</>}
      </section>
    </div>
  );

  const renderAdminDresses = () => (
    <div className="admin-content">
      <div className="admin-heading"><div><p className="eyebrow">YOUR INVENTORY</p><h1>Costume collection</h1><p>Keep every little dream within reach.</p></div><button className="primary-button" onClick={() => openDressEditor()}><Icon name="plus" size={17} /> Add a costume</button></div>
      <div className="admin-table panel-card"><div className="table-heading"><span>Costume</span><span>Category</span><span>Age range</span><span>Rent / day</span><span>Buy price</span><span>In stock</span><span>Action</span></div>
        {dresses.length === 0
          ? <p className="booking-empty">No costumes in your collection yet. Add one to get started.</p>
          : dresses.map((dress) => <div className="table-row" key={dress.id}><div className="table-costume"><img src={dress.image} alt="" /><b>{dress.name}</b></div><span>{dress.category}</span><span>{dress.age}</span><b>₹{formatPrice(dress.price)}</b><div className="table-buy-price"><b>₹{formatPrice(dress.buyPrice)}</b><small>{dress.isSellable === false ? 'Not for sale' : 'For sale'}</small></div><span>{dress.stock} pieces</span><div className="table-actions"><button className="icon-button" onClick={() => openDressEditor(dress)} aria-label={`Edit ${dress.name}`}><Icon name="edit" size={17} /></button><button className="icon-button costume-delete-button" onClick={() => setModal({ type: 'dress-delete', dress })} aria-label={`Delete ${dress.name}`}><Icon name="trash" size={17} /></button></div></div>)}
      </div>
    </div>
  );

  const renderAdminUsers = () => (
    <div className="admin-content">
      <div className="admin-heading"><div><p className="eyebrow">THE PEOPLE BEHIND THE MAGIC</p><h1>Families & customers</h1><p>Manage your community and their accounts.</p></div><span className="collection-count">{users.length} accounts</span></div>
      <div className="admin-table panel-card"><div className="user-table-heading"><span>Family</span><span>Joined</span><span>Orders</span><span>Status</span><span>Action</span></div>
        {users.length === 0
          ? <p className="booking-empty">No registered families yet.</p>
          : users.map((user, index) => <div className="user-table-row" key={getCustomerKey(user)}><div className="table-costume"><div className={`user-avatar avatar-${index % 4}`}>{user.name.split(' ').map((part) => part[0]).join('')}</div><div className="inventory-name"><b>{user.name}</b><span>{user.email || user.phone}</span></div></div><span>{user.joined}</span><span>{user.orders} orders</span><span className="status-pill">{user.status}</span><div className="table-actions user-actions"><button className="text-button" onClick={() => setModal({ type: 'customer-details', customer: user })}>Details</button><button className="icon-button costume-delete-button" onClick={() => setModal({ type: 'customer-delete', customer: user })} aria-label={`Delete ${user.name}`} title="Delete customer"><Icon name="trash" size={16} /></button></div></div>)}
      </div>
      <p className="privacy-note"><Icon name="lock" size={15} /> Customer information is only visible to signed-in administrators.</p>
    </div>
  );

  const renderContent = () => {
    if (authOpen) return renderAuthPage();
    if (activeView === 'dress-detail') return renderDressDetails();
    if (currentUser?.role === 'User' && activeView === 'account') return renderUserDashboard();
    if (activeView === 'school') return <SchoolGroupBookings onSubmit={submitSchoolEnquiry} onLookup={lookupSchoolEnquiry} />;
    if (currentUser?.role === 'Admin') {
      if (activeView === 'overview') return renderAdminOverview();
      if (activeView === 'dresses') return renderAdminDresses();
      if (activeView === 'users') return renderAdminUsers();
      if (activeView === 'offline') return renderOfflineDashboard();
      if (activeView === 'rentals') return <AdminRentalCalendar bookings={bookings} onAction={handleRentalAction} />;
      if (activeView === 'bulk-enquiries') return <AdminBulkEnquiries enquiries={bulkEnquiries} dresses={dresses} bookings={bookings} onSave={saveBulkEnquiry} onSend={sendBulkQuotation} onConvert={convertBulkEnquiry} />;
    }
    return renderCollection();
  };

  const pageTitle = activeView === 'dress-detail'
    ? selectedDress?.name || 'Costume details'
    : activeView === 'account'
      ? 'My dashboard'
      : activeView === 'collection'
        ? 'The collection'
        : activeView === 'saved'
          ? 'Saved looks'
          : activeView === 'overview'
            ? 'Overview'
            : activeView === 'offline'
              ? 'Offline booking'
            : activeView === 'users'
              ? 'Families & users'
                : activeView === 'rentals'
                  ? 'Rental calendar'
                  : activeView === 'bulk-enquiries' || activeView === 'school'
                    ? 'School & group bookings'
              : 'Manage costumes';

  return (
    <div className="app-shell" data-theme={theme}>
      {!authOpen && <aside className="sidebar">
        <a className="brand" href="#home" onClick={(event) => { event.preventDefault(); setActiveView('collection'); }}><img className="brand-emblem" src={`${process.env.PUBLIC_URL}/house-of-garg-emblem.png`} alt="House of Garg emblem" /><img className="brand-wordmark" src={`${process.env.PUBLIC_URL}/house-of-garg-wordmark.png`} alt="House of Garg — Fancy Dress & Costumes" /></a>
        {!currentUser && <><div className="sidebar-label">DISCOVER</div><nav className="main-nav">{navItem('collection', 'home', 'Collection')}{navItem('saved', 'heart', 'Saved looks')}{navItem('school', 'school', 'School & groups')}</nav></>}
        {currentUser?.role === 'User' && <><div className="sidebar-label">MY ACCOUNT</div><nav className="main-nav">{navItem('account', 'users', 'Dashboard')}{navItem('collection', 'home', 'Collection')}{navItem('saved', 'heart', 'Saved looks')}{navItem('school', 'school', 'School & groups')}</nav></>}
        {currentUser?.role === 'Admin' && <><div className="sidebar-label">ADMIN STUDIO</div><nav className="main-nav">{navItem('overview', 'chart', 'Admin dashboard')}{navItem('rentals', 'calendar', 'Rental calendar')}{navItem('bulk-enquiries', 'school', 'School & groups')}{navItem('offline', 'bag', 'Offline bookings')}{navItem('dresses', 'grid', 'Manage costumes')}{navItem('users', 'users', 'Families & users')}{navItem('collection', 'home', 'Storefront')}</nav></>}
        <div className="sidebar-bottom">
          <div className="sidebar-promo"><div className="promo-sparkle">✷</div><b>A little imagination<br />goes a long way.</b><span>Make their next day magical.</span><button onClick={() => { setActiveView('collection'); document.getElementById('collection-grid')?.scrollIntoView({ behavior: 'smooth' }); }}>Explore looks <Icon name="arrow" size={14} /></button></div>
          <div className="account-entry" role={!currentUser ? 'button' : undefined} tabIndex={!currentUser ? 0 : undefined} onClick={!currentUser ? () => openAuth('User') : undefined} onKeyDown={!currentUser ? (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              openAuth('User');
            }
          } : undefined}>{currentUser ? <><div className="user-avatar avatar-3">{currentUser.name?.slice(0, 1)}</div><div className="account-name"><b>{currentUser.name}</b><span>{currentUser.role} account</span></div><button className="signout-button" onClick={handleSignOut}>Sign out</button></> : <><div className="avatar-placeholder">♡</div><div className="account-name"><b>Welcome, dreamer!</b><span>Sign in for your account</span></div></>}</div>
        </div>
      </aside>}
      <main className={`main-area ${authOpen ? 'auth-main-area' : ''}`}>
          {!authOpen && <header className="topbar"><div className="breadcrumb"><span>Home</span><span className="crumb-slash">/</span>{activeView === 'dress-detail' ? <><button className="breadcrumb-link" onClick={() => setActiveView('collection')}>Collection</button><span className="crumb-slash">/</span><b>{pageTitle}</b></> : <b>{pageTitle}</b>}</div><div className="topbar-actions"><ThemeToggle theme={theme} onToggle={toggleTheme} /><button className="profile-button" onClick={() => currentUser ? setActiveView(currentUser.role === 'Admin' ? 'overview' : 'account') : openAuth('User')}>{currentUser ? <><span className="profile-avatar">{currentUser.name?.slice(0, 1)}</span><span>{currentUser.name?.split(' ')[0]}</span></> : <><span className="profile-icon"><Icon name="users" size={17} /></span><span>My account</span></>}<span className="profile-chevron">⌄</span></button></div></header>}
        {renderContent()}
        {!authOpen && <footer className="site-footer"><span>© 2026 House of Garg</span><span>Fancy dress & costumes <b>✦</b></span></footer>}
      </main>

      {modal?.type === 'dress-delete' && (
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setModal(null); }}>
          <section className="dialog delete-dialog" role="alertdialog" aria-modal="true" aria-labelledby="delete-costume-title" aria-describedby="delete-costume-description">
            <button className="modal-close" onClick={() => setModal(null)} aria-label="Close"><Icon name="close" size={19} /></button>
            <p className="eyebrow">INVENTORY</p>
            <h2 id="delete-costume-title">Delete costume?</h2>
            <p id="delete-costume-description" className="dialog-copy">Remove <b>{modal.dress.name}</b> from your collection? Existing booking records will remain in your register.</p>
            <div className="delete-dialog-actions"><button className="secondary-button" onClick={() => setModal(null)}>Keep costume</button><button className="danger-button" onClick={deleteCostume}>Delete costume</button></div>
          </section>
        </div>
      )}
      {modal?.type === 'customer-delete' && (
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !customerDeleteBusy) setModal(null); }}>
          <section className="dialog delete-dialog" role="alertdialog" aria-modal="true" aria-labelledby="delete-customer-title" aria-describedby="delete-customer-description">
            <button className="modal-close" onClick={() => setModal(null)} aria-label="Close" disabled={customerDeleteBusy}><Icon name="close" size={19} /></button>
            <p className="eyebrow">CUSTOMER REGISTER</p>
            <h2 id="delete-customer-title">Delete customer?</h2>
            <p id="delete-customer-description" className="dialog-copy">Permanently delete <b>{modal.customer.name}</b>, their account, and all their booking history. This cannot be undone.</p>
            <div className="delete-dialog-actions"><button className="secondary-button" disabled={customerDeleteBusy} onClick={() => setModal(null)}>Keep customer</button><button className="danger-button" disabled={customerDeleteBusy} onClick={deleteCustomer}>{customerDeleteBusy ? 'Deleting…' : 'Delete customer'}</button></div>
          </section>
        </div>
      )}
      {modal?.type === 'dress-edit' && (
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setModal(null); }}>
          <section className="dialog edit-dialog" role="dialog" aria-modal="true" aria-labelledby="edit-title">
            <button className="modal-close" onClick={() => setModal(null)} aria-label="Close"><Icon name="close" size={19} /></button>
            <p className="eyebrow">YOUR STUDIO</p>
            <h2 id="edit-title">{modal.dress ? 'Edit costume' : 'Add a costume'}</h2>
            <p className="dialog-copy">Update the costume details, pricing, and size chart.</p>
            <form onSubmit={handleDressSave}>
              <label className="form-label">Costume name<input required name="name" defaultValue={modal.dress?.name || ''} placeholder="e.g. Little Storybook Hero" /></label>
              <div className="form-two-col">
                <label className="form-label">Category<select name="category" defaultValue={modal.dress?.category || 'Fantasy'}>{categories.slice(1).map((item) => <option key={item}>{item}</option>)}</select></label>
                <label className="form-label">Age range<input required name="age" defaultValue={modal.dress?.age || ''} placeholder="e.g. 4–7 years" /></label>
              </div>
              <div className="form-two-col">
                <label className="form-label">Rent price per day (₹)<input required type="number" min="0" name="price" defaultValue={modal.dress?.price || ''} /></label>
                <label className="form-label">Buy price (₹)<input required type="number" min="0" name="buyPrice" defaultValue={modal.dress?.buyPrice || ''} /></label>
              </div>
              <label className="form-label">Available pieces<input required type="number" min="0" name="stock" defaultValue={modal.dress?.stock || ''} /></label>
              <div className="costume-image-editor">
                <img src={uploadedImage || costumeImageUrl} alt={`${modal.dress?.name || 'Costume'} preview`} />
                <div>
                  <label className="form-label">Image URL<input type="url" name="imageUrl" value={costumeImageUrl} onChange={(event) => { setCostumeImageUrl(event.target.value); setUploadedImage(''); }} placeholder="https://example.com/costume.jpg" /></label>
                  <label className="form-label">Or upload an image<input type="file" name="imageFile" accept="image/*" onChange={handleCostumeImageUpload} /><small>Images are optimized before saving.</small></label>
                </div>
              </div>
              <label className="sellable-toggle"><input type="checkbox" name="isSellable" defaultChecked={modal.dress?.isSellable !== false} /><span><b>Offer this costume for purchase</b><small>When disabled, customers can still view and rent it, but cannot buy it.</small></span></label>
              <div className="size-editor">
                <p>Size chart <span>Chest and length in cm</span></p>
                <div className="size-editor-head"><span>Size</span><span>Age</span><span>Chest</span><span>Length</span><span /></div>
                {sizeChartRows.map((row, index) => (
                  <div className="size-editor-row" key={index}>
                    <label><span className="sr-only">Size label - {row.size || index + 1}</span><input required value={row.size} onChange={(event) => updateSizeChartRow(index, 'size', event.target.value)} /></label>
                    <label><span className="sr-only">{row.size || `Size ${index + 1}`} age range</span><input required value={row.age} onChange={(event) => updateSizeChartRow(index, 'age', event.target.value)} /></label>
                    <label><span className="sr-only">Chest (cm) - {row.size || index + 1}</span><input required type="number" min="1" value={row.chest} onChange={(event) => updateSizeChartRow(index, 'chest', event.target.value)} /></label>
                    <label><span className="sr-only">Length (cm) - {row.size || index + 1}</span><input required type="number" min="1" value={row.length} onChange={(event) => updateSizeChartRow(index, 'length', event.target.value)} /></label>
                    <button className="icon-button size-row-remove" type="button" disabled={sizeChartRows.length <= 1} onClick={() => removeSizeChartRow(index)} aria-label={`Remove size ${row.size || index + 1}`} title="Remove size"><Icon name="trash" size={14} /></button>
                  </div>
                ))}
                <div className="size-editor-actions"><button className="secondary-button" type="button" onClick={addSizeChartRow}><Icon name="plus" size={14} /> Add size</button></div>
              </div>
              <button className="primary-button auth-submit" type="submit" disabled={imageUploadBusy}>{imageUploadBusy ? 'Optimizing image…' : modal.dress ? 'Save changes' : 'Add to collection'} <Icon name="arrow" size={16} /></button>
            </form>
          </section>
        </div>
      )}
      {modal?.type === 'user-profile' && (
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setModal(null); }}>
          <section className="dialog customer-details-dialog" role="dialog" aria-modal="true" aria-labelledby="user-profile-title">
            <button className="modal-close" onClick={() => setModal(null)} aria-label="Close"><Icon name="close" size={19} /></button>
            <p className="eyebrow">FAMILY ACCOUNT</p>
            <h2 id="user-profile-title">Edit profile</h2>
            <p className="dialog-copy">Update the contact details saved to your account.</p>
            <form onSubmit={handleProfileSave}>
              <label className="form-label">Full name<input required name="name" autoComplete="name" defaultValue={modal.profile.name} /></label>
              <label className="form-label">Email address<input required type="email" name="email" autoComplete="email" defaultValue={modal.profile.email} /></label>
              <label className="form-label">Phone number<input required type="tel" name="phone" autoComplete="tel" defaultValue={modal.profile.phone} /></label>
              <label className="form-label">Address<textarea required name="address" autoComplete="street-address" rows="3" defaultValue={modal.profile.address} /></label>
              <button className="primary-button auth-submit" type="submit">Save profile <Icon name="arrow" size={16} /></button>
            </form>
          </section>
        </div>
      )}
      {modal?.type === 'customer-details' && (
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setModal(null); }}>
          <section className="dialog customer-details-dialog" role="dialog" aria-modal="true" aria-labelledby="customer-details-title">
            <button className="modal-close" onClick={() => setModal(null)} aria-label="Close"><Icon name="close" size={19} /></button>
            <p className="eyebrow">CUSTOMER REGISTER</p>
            <h2 id="customer-details-title">{modal.customer.name}</h2>
            <p className="dialog-copy">Registered customer details and booking summary.</p>
            <dl className="customer-details-list">
              <div><dt>Phone</dt><dd>{modal.customer.phone || 'Not provided'}</dd></div>
              <div><dt>Email</dt><dd>{modal.customer.email || 'Not provided'}</dd></div>
              <div><dt>Address</dt><dd>{modal.customer.address || 'Not provided'}</dd></div>
              <div><dt>Customer since</dt><dd>{modal.customer.joined}</dd></div>
              <div><dt>Bookings</dt><dd>{modal.customer.orders}</dd></div>
            </dl>
          </section>
        </div>
      )}
      {notice && <div className="toast"><span>✦</span>{notice}</div>}
    </div>
  );
}

export default App;
