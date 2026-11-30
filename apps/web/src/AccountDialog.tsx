import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { HStack } from '@astryxdesign/core/HStack';
import { Layout, LayoutContent } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { VStack } from '@astryxdesign/core/VStack';
import { useState, type FormEvent } from 'react';
import { ApiError, apiRequest, setSession, type Session, type User } from './session';

type AccountProps = { user: User | null; close: () => void };

export function AccountDialog({ user, close }: AccountProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [registering, setRegistering] = useState(false);
  const [failure, setFailure] = useState('');
  const [pending, setPending] = useState(false);
  const title = user ? 'Tài khoản của bạn' : registering ? 'Tạo tài khoản' : 'Đăng nhập';

  async function submit(event: FormEvent<HTMLElement>) {
    event.preventDefault();
    if (pending) return;
    if (registering && password.length < 12) {
      setFailure('Mật khẩu cần ít nhất 12 ký tự.');
      return;
    }
    setFailure('');
    setPending(true);
    try {
      const credentials = JSON.stringify({ email, password });
      if (registering) await apiRequest('/auth/register', { method: 'POST', body: credentials });
      setSession(await apiRequest<Session>('/auth/login', { method: 'POST', body: credentials }));
      close();
    } catch (error) {
      const code = error instanceof ApiError ? error.code : '';
      if (code === 'INVALID_CREDENTIALS') setFailure('Email hoặc mật khẩu chưa đúng.');
      else if (code === 'EMAIL_IN_USE') setFailure('Email này đã có tài khoản.');
      else if (code === 'VALIDATION_ERROR') setFailure('Kiểm tra lại email và mật khẩu.');
      else if (code === 'RATE_LIMITED') setFailure('Bạn thử quá nhiều lần. Hãy chờ rồi đăng nhập lại.');
      else setFailure('Không kết nối được dịch vụ đăng nhập. Vui lòng thử lại.');
    } finally {
      setPending(false);
    }
  }

  async function logout() {
    setFailure('');
    setPending(true);
    try {
      await apiRequest('/auth/logout', { method: 'POST' });
      setSession(null);
      close();
    } catch {
      setFailure('Chưa đăng xuất được. Vui lòng thử lại.');
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog isOpen onOpenChange={open => { if (!open && !pending) close(); }} width="min(28rem, 94vw)" purpose="form">
      <Layout height="auto" header={<DialogHeader title={title} onOpenChange={open => { if (!open && !pending) close(); }} />}>
        <LayoutContent>
          <VStack gap={3} paddingBlockEnd={3}>
            {failure && <Banner status="error" title={failure} role="alert" />}
            {user ? (
              <VStack gap={3}>
                <Text as="p">{user.email}</Text>
                <Button label="Đăng xuất" isLoading={pending} onClick={() => void logout()} />
              </VStack>
            ) : (
              <VStack as="form" gap={3} onSubmit={submit}>
                <TextInput label="Email" type="email" value={email} onChange={setEmail} autoComplete="email" isRequired />
                <TextInput label="Mật khẩu" type="password" value={password} onChange={setPassword} isRequired
                  autoComplete={registering ? 'new-password' : 'current-password'} />
                <Button label={title} isLoading={pending} type="submit" variant="primary" size="lg" />
                <HStack justify="center">
                  <Button variant="ghost" isDisabled={pending}
                    label={registering ? 'Đã có tài khoản? Đăng nhập' : 'Chưa có tài khoản? Đăng ký'}
                    onClick={() => { setRegistering(!registering); setFailure(''); }} />
                </HStack>
              </VStack>
            )}
          </VStack>
        </LayoutContent>
      </Layout>
    </Dialog>
  );
}
