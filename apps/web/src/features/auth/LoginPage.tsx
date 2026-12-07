import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { LoginRequestSchema, type LoginRequest } from '@freshbridge/contracts';
import { ApiClientError, useAuth } from '../../lib/auth/authContext.js';

export function LoginPage() {
  const { login } = useAuth();
  const [serverError, setServerError] = useState<string | null>(null);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<LoginRequest>({
    resolver: zodResolver(LoginRequestSchema),
    defaultValues: { email: '', password: '' },
  });

  const onSubmit = async (values: LoginRequest) => {
    setServerError(null);
    try {
      await login(values);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setServerError(err.message);
      } else {
        setServerError('Unable to sign in');
      }
    }
  };

  return (
    <section aria-labelledby="login-heading" style={{ maxWidth: 420, margin: '2rem auto' }}>
      <h2 id="login-heading">Sign in to FreshBridge</h2>
      <p style={{ color: '#52525b', fontSize: '0.9rem' }}>
        Synthetic academic accounts only. Access tokens stay in memory.
      </p>

      {serverError && (
        <div role="alert" style={{ padding: '0.75rem', background: '#fef2f2', color: '#991b1b', borderRadius: 6, marginBottom: '1rem' }}>
          {serverError}
        </div>
      )}

      <form onSubmit={handleSubmit(onSubmit)} noValidate style={{ display: 'grid', gap: '0.75rem' }}>
        <label style={{ display: 'grid', gap: '0.25rem' }}>
          <span>Email</span>
          <input type="email" {...register('email')} placeholder="donor@freshmart.example" />
          {errors.email && <small style={{ color: '#b91c1c' }}>{errors.email.message}</small>}
        </label>

        <label style={{ display: 'grid', gap: '0.25rem' }}>
          <span>Password</span>
          <input type="password" {...register('password')} />
          {errors.password && <small style={{ color: '#b91c1c' }}>{errors.password.message}</small>}
        </label>

        <button type="submit" disabled={isSubmitting}>
          {isSubmitting ? 'Signing in...' : 'Sign In'}
        </button>
      </form>
    </section>
  );
}
