import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import request from 'supertest';
import * as bcrypt from 'bcryptjs';
import { AppModule } from '../src/app.module';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';

/**
 * E2E de los endpoints de la 4a. Corre contra la base real de Supabase con un
 * admin y sereno de prueba que se crean y se borran en el archivo; el resto de
 * datos se crea por HTTP y se limpia al final.
 *
 * DANGER: no correr contra una base con datos reales. El archivo marca los
 * usuarios de prueba como E2E y limpia todo lo que crea.
 */
describe('Backend 4a (e2e)', () => {
  let app: INestApplication;
  let ds: DataSource;

  const ADMIN = { dni: '99999998', rol: 'ADMIN', pass: 'e2e-test-pass-1' };
  const SERENO = { dni: '99999997', rol: 'SERENO', pass: 'e2e-test-pass-2' };
  const DIRECTIVO = { dni: '99999996', rol: 'DIRECTIVO', pass: 'e2e-test-pass-3' };

  let adminId: string;
  let serenoId: string;
  let directivoId: string;
  let unidadId: string;
  let tokenAdmin: string;
  let tokenSereno: string;
  let tokenDirectivo: string;
  const createdIncidentIds: string[] = [];
  // Ids de las unidades que ESTE archivo crea por HTTP; el cleanup borra solo
  // esas (no por codigo, que podria coincidir con datos reales).
  const createdUnitIds: string[] = [];

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    // Debe reflejar main.ts: mismo prefijo global, pipes y filtro.
    (app as NestExpressApplication).setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();

    ds = moduleRef.get(DataSource);

    // Datos de prueba: tres usuarios con hash bcrypt real calculado ahora.
    for (const u of [ADMIN, SERENO, DIRECTIVO]) {
      const hash = bcrypt.hashSync(u.pass, 12);
      const [row] = await ds.query(
        `INSERT INTO usuarios (dni, nombres, apellidos, email, password_hash, rol_id)
         VALUES ($1, 'E2E', 'Test ' || $2, $4, $3, (SELECT id FROM roles WHERE nombre = $2))
         RETURNING id`,
        [u.dni, u.rol, hash, `${u.dni}@e2e.local`],
      );
      if (u.rol === 'ADMIN') adminId = row.id;
      if (u.rol === 'SERENO') serenoId = row.id;
      if (u.rol === 'DIRECTIVO') directivoId = row.id;
    }

    tokenAdmin = await login(ADMIN.dni, ADMIN.pass);
    tokenSereno = await login(SERENO.dni, SERENO.pass);
    tokenDirectivo = await login(DIRECTIVO.dni, DIRECTIVO.pass);
  }, 90000);

  afterAll(async () => {
    try {
      await ds.query(`DELETE FROM alertas WHERE incidencia_id = ANY($1::uuid[])`, [createdIncidentIds]);
      await ds.query(`DELETE FROM incidencias WHERE id = ANY($1::uuid[])`, [createdIncidentIds]);
      await ds.query(`DELETE FROM refresh_tokens WHERE usuario_id = ANY($1::uuid[])`, [[adminId, serenoId, directivoId]]);
      // Solo las unidades que este archivo creo (por id), no por codigo.
      if (createdUnitIds.length) {
        await ds.query(`DELETE FROM ubicaciones_unidad WHERE unidad_id = ANY($1::uuid[])`, [createdUnitIds]);
        await ds.query(`DELETE FROM unidades_serenazgo WHERE id = ANY($1::uuid[])`, [createdUnitIds]);
      }
      // Solo los usuarios que este archivo inserto (por id).
      await ds.query(`DELETE FROM usuarios WHERE id = ANY($1::uuid[])`, [[adminId, serenoId, directivoId]]);
    } finally {
      if (app) await app.close();
      if (ds?.isInitialized) await ds.destroy();
    }
  });

  async function login(dni: string, password: string): Promise<string> {
    const res = await request(app.getHttpServer()).post('/api/v1/auth/login').send({ dni, password });
    expect(res.status).toBe(200);
    return res.body.accessToken;
  }

  test('POST /auth/login funciona con el admin de prueba', () => {
    expect(tokenAdmin).toBeTruthy();
  });

  describe('GET /catalogos/tipos-incidencia', () => {
    it('devuelve el catalogo a un usuario autenticado', async () => {
      const res = await request(app.getHttpServer())
        .get('/api/v1/catalogos/tipos-incidencia')
        .set('Authorization', `Bearer ${tokenAdmin}`);
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body)).toBe(true);
      const nombres = res.body.map((t: any) => t.nombre);
      expect(nombres.join(' ')).toContain('Robo');
    });

    it('rechaza sin token', async () => {
      const res = await request(app.getHttpServer()).get('/api/v1/catalogos/tipos-incidencia');
      expect(res.status).toBe(401);
    });
  });

  describe('unidades: query por placa, roles, campos minimos', () => {
    it('ADMIN puede crear una unidad y filtrarla por placa', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/unidades')
        .set('Authorization', `Bearer ${tokenAdmin}`)
        .send({ codigo: 'EGA-999', tipo: 'PATRULLA', placa: 'EGA-999' });
      expect(res.status).toBe(201);
      unidadId = res.body.id;
      createdUnitIds.push(unidadId);

      const list = await request(app.getHttpServer())
        .get('/api/v1/unidades?placa=ega-999') // normaliza a EGA-999
        .set('Authorization', `Bearer ${tokenAdmin}`);
      expect(list.status).toBe(200);
      const found = list.body.find((u: any) => u.placa === 'EGA-999');
      expect(found).toBeTruthy();
      // Campos minimos, sin DNI: responsable es un uuid, nunca el DNI del sereno.
      expect(JSON.stringify(list.body)).not.toContain('"dni"');
    });

    it('DIRECTIVO puede listar unidades (tiene rol operativo)', async () => {
      // GET /unidades ahora exige SERENO/OPERADOR/ADMIN/DIRECTIVO; DIRECTIVO
      // esta en la lista, asi que recibe el listado (200), no 403.
      const res = await request(app.getHttpServer())
        .get('/api/v1/unidades')
        .set('Authorization', `Bearer ${tokenDirectivo}`);
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body)).toBe(true);
    });

    it('GET /unidades sin token recibe 401', async () => {
      const res = await request(app.getHttpServer()).get('/api/v1/unidades');
      expect(res.status).toBe(401);
    });

    it('PATCH /unidades/:id actualiza la placa', async () => {
      const res = await request(app.getHttpServer())
        .patch(`/api/v1/unidades/${unidadId}`)
        .set('Authorization', `Bearer ${tokenAdmin}`)
        .send({ placa: 'EGA-888' });
      expect(res.status).toBe(200);
      expect(res.body.placa).toBe('EGA-888');
      // Restauramos la placa para el login por placa.
      await request(app.getHttpServer())
        .patch(`/api/v1/unidades/${unidadId}`)
        .set('Authorization', `Bearer ${tokenAdmin}`)
        .send({ placa: 'EGA-999' });
    });

    it('DELETE /unidades/:id hace baja logica y la unidad desaparece del listado', async () => {
      // Se asigna el sereno primero para que despues podamos probar varios
      // endpoints con ella antes de darla de baja.
      await request(app.getHttpServer())
        .patch(`/api/v1/unidades/${unidadId}/responsable`)
        .set('Authorization', `Bearer ${tokenAdmin}`)
        .send({ usuarioId: serenoId });

      const res = await request(app.getHttpServer())
        .delete(`/api/v1/unidades/${unidadId}`)
        .set('Authorization', `Bearer ${tokenAdmin}`);
      expect(res.status).toBe(200);

      const list = await request(app.getHttpServer())
        .get('/api/v1/unidades?placa=EGA-999')
        .set('Authorization', `Bearer ${tokenAdmin}`);
      expect(list.body.find((u: any) => u.placa === 'EGA-999')).toBeUndefined();

      // Y el login por placa de esa unidad ya no devuelve acceso.
      const login = await request(app.getHttpServer())
        .post('/api/v1/auth/login/patrullero')
        .send({ placa: 'EGA-999', password: SERENO.pass });
      expect(login.status).toBe(401);
    });
  });

  describe('POST /auth/login/patrullero', () => {
    let unidadLoginId: string;

    beforeAll(async () => {
      // Nueva unidad activa con placa para el login por placa.
      const res = await request(app.getHttpServer())
        .post('/api/v1/unidades')
        .set('Authorization', `Bearer ${tokenAdmin}`)
        .send({ codigo: 'EGA-998', tipo: 'PATRULLA', placa: 'EGA-998' });
      unidadLoginId = res.body.id;
      createdUnitIds.push(unidadLoginId);
      await request(app.getHttpServer())
        .patch(`/api/v1/unidades/${unidadLoginId}/responsable`)
        .set('Authorization', `Bearer ${tokenAdmin}`)
        .send({ usuarioId: serenoId });
    });

    afterAll(async () => {
      await request(app.getHttpServer())
        .delete(`/api/v1/unidades/${unidadLoginId}`)
        .set('Authorization', `Bearer ${tokenAdmin}`);
    });

    it('devuelve 200 con placa normalizada y password correcta', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/auth/login/patrullero')
        .send({ placa: '  ega-998 ', password: SERENO.pass });
      expect(res.status).toBe(200);
      expect(res.body.accessToken).toBeTruthy();
      expect(res.body.usuario.rol).toBe('SERENO');
    });

    it('placa inexistente da el mismo mensaje que password mal', async () => {
      const a = await request(app.getHttpServer())
        .post('/api/v1/auth/login/patrullero')
        .send({ placa: 'NO-999', password: 'x' });
      const b = await request(app.getHttpServer())
        .post('/api/v1/auth/login/patrullero')
        .send({ placa: 'EGA-998', password: 'x' });
      expect(a.status).toBe(401);
      expect(b.status).toBe(401);
      expect(a.body.message).toBe(b.body.message);
    });

    it('aplica rate limit despues de 8 intentos con la misma placa', async () => {
      // El limite del archivo (LIMITE_PLACA=8) es sobre intentos con la misma
      // placa en 15 min, contando si exitieron o no. Los 8 primeros habrian
      // sido 401; el noveno devuelve 429.
      let last = 0;
      for (let i = 0; i < 9; i++) {
        const res = await request(app.getHttpServer())
          .post('/api/v1/auth/login/patrullero')
          .send({ placa: 'LIM-999', password: 'x' });
        last = res.status;
      }
      expect(last).toBe(429);
    });
  });

  describe('GET /incidencias/zonas-calor', () => {
    it('permite acceso publico sin autenticacion (200)', async () => {
      const res = await request(app.getHttpServer())
        .get('/api/v1/incidencias/zonas-calor');
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body)).toBe(true);
    });

    it('SERENO autenticado tambien puede consultar (200)', async () => {
      const res = await request(app.getHttpServer())
        .get('/api/v1/incidencias/zonas-calor')
        .set('Authorization', `Bearer ${tokenSereno}`);
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body)).toBe(true);
    });

    it('DIRECTIVO puede consultar y recibe datos agregados', async () => {
      // Tres ROBO en el mismo punto para superar umbral de privacidad (peso < 3 no se expone).
      const base = { tipoId: await tipoIdDe('ROBO'), latitud: -3.4860, longitud: -80.2435, descripcion: 'E2E' };
      const c1 = await request(app.getHttpServer())
        .post('/api/v1/incidencias')
        .set('Authorization', `Bearer ${tokenAdmin}`)
        .send(base);
      const c2 = await request(app.getHttpServer())
        .post('/api/v1/incidencias')
        .set('Authorization', `Bearer ${tokenAdmin}`)
        .send(base);
      const c3 = await request(app.getHttpServer())
        .post('/api/v1/incidencias')
        .set('Authorization', `Bearer ${tokenAdmin}`)
        .send(base);
      expect([c1.status, c2.status, c3.status]).toEqual([201, 201, 201]);
      createdIncidentIds.push(c1.body.id, c2.body.id, c3.body.id);

      const ayer = new Date(Date.now() - 24 * 3600_000).toISOString();
      const res = await request(app.getHttpServer())
        .get(`/api/v1/incidencias/zonas-calor?tipo=ROBO&desde=${encodeURIComponent(ayer)}`)
        .set('Authorization', `Bearer ${tokenDirectivo}`);
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body)).toBe(true);
      const celda = res.body.find((z: any) => Number(z.peso) >= 3 && z.tipo_mas_comun?.includes('Robo'));
      expect(celda).toBeTruthy();
      expect(celda).toEqual(expect.objectContaining({
        lat: expect.any(Number),
        lng: expect.any(Number),
        peso: expect.any(Number),
        tipo_mas_comun: expect.any(String),
      }));
      expect(Object.keys(celda).sort()).toEqual(['lat', 'lng', 'peso', 'tipo_mas_comun'].sort());
      // Nunca filas individuales ni PII.
      expect(JSON.stringify(res.body)).not.toContain('"reportadoPor"');
      expect(JSON.stringify(res.body)).not.toContain('"descripcion"');
      expect(JSON.stringify(res.body)).not.toContain('"telefono"');
      expect(JSON.stringify(res.body)).not.toContain('"id"');
      // Coordenadas son centro de celda (~100m), no el punto exacto reportado.
      expect(celda.lat).not.toBe(-3.4860);
      expect(celda.lng).not.toBe(-80.2435);
    });

    it('no devuelve celdas con peso menor al umbral configurable', async () => {
      const prev = process.env.ZONAS_CALOR_MIN_PESO;
      process.env.ZONAS_CALOR_MIN_PESO = '3';
      try {
        // Coordenada en el Pacífico (océano), ~1000 km al oeste de Perú.
        // Garantiza celda ~100m vacía incluso con datos residuales en CI.
        const lat = -10.0000;
        const lng = -90.0000;
        const tipoId = await tipoIdDe('ROBO');

        // Verificación previa: la celda debe estar vacía (peso 0).
        const ayer = new Date(Date.now() - 24 * 3600_000).toISOString();
        const pre = await request(app.getHttpServer())
          .get(`/api/v1/incidencias/zonas-calor?tipo=ROBO&desde=${encodeURIComponent(ayer)}`)
          .set('Authorization', `Bearer ${tokenDirectivo}`);
        expect(pre.status).toBe(200);
        const preExistente = pre.body.find(
          (z: any) => Math.abs(z.lat - lat) < 0.002 && Math.abs(z.lng - lng) < 0.002,
        );
        expect(preExistente).toBeUndefined();

        // Un SOLO incidente -> peso 1, minPeso=3 => debe filtrarse.
        const c1 = await request(app.getHttpServer())
          .post('/api/v1/incidencias')
          .set('Authorization', `Bearer ${tokenAdmin}`)
          .send({ tipoId, latitud: lat, longitud: lng, descripcion: 'E2E umbral' });
        expect(c1.status).toBe(201);
        createdIncidentIds.push(c1.body.id);

        const res = await request(app.getHttpServer())
          .get(`/api/v1/incidencias/zonas-calor?tipo=ROBO&desde=${encodeURIComponent(ayer)}`)
          .set('Authorization', `Bearer ${tokenDirectivo}`);
        expect(res.status).toBe(200);
        expect(Array.isArray(res.body)).toBe(true);

        // La celda del incidente creado no debe aparecer (peso 1 < 3).
        const creada = res.body.find(
          (z: any) => Math.abs(z.lat - lat) < 0.002 && Math.abs(z.lng - lng) < 0.002,
        );
        expect(creada).toBeUndefined();

        // Además, TODAS las celdas devueltas deben cumplir peso >= minPeso.
        for (const z of res.body) {
          expect(z.peso).toBeGreaterThanOrEqual(3);
        }
      } finally {
        if (prev === undefined) delete process.env.ZONAS_CALOR_MIN_PESO;
        else process.env.ZONAS_CALOR_MIN_PESO = prev;
      }
    });

    it('excluye alertas sin_ubicacion del mapa de calor', async () => {
      const [inc] = await ds.query(
        `INSERT INTO incidencias (tipo_id, descripcion, prioridad, ubicacion, reportado_por)
         VALUES ($1, 'E2E sin ubicacion', 'CRITICA', ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography, $4)
         RETURNING id`,
        [await tipoIdDe('ROBO'), -80.2461, -3.4891, adminId],
      );
      createdIncidentIds.push(inc.id);
      await ds.query(
        `INSERT INTO alertas (incidencia_id, ubicacion, estado, origen, sin_ubicacion)
         VALUES ($1, ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography, 'ACTIVA', 'APP', true)`,
        [inc.id, -80.2461, -3.4891],
      );

      const ayer = new Date(Date.now() - 24 * 3600_000).toISOString();
      const res = await request(app.getHttpServer())
        .get(`/api/v1/incidencias/zonas-calor?tipo=ROBO&desde=${encodeURIComponent(ayer)}`)
        .set('Authorization', `Bearer ${tokenDirectivo}`);
      expect(res.status).toBe(200);
      const falsa = (res.body as any[]).find((z) => Math.abs(z.lat - (-3.4891)) < 0.0015 && Math.abs(z.lng - (-80.2461)) < 0.0015);
      expect(falsa).toBeUndefined();
    });
  });

  describe('POST /auth/refresh', () => {
    it('rota el refresh y rechaza el reuso (un solo uso)', async () => {
      const ses = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ dni: ADMIN.dni, password: ADMIN.pass });
      const rt = ses.body.refreshToken as string;

      const first = await request(app.getHttpServer())
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: rt });
      expect(first.status).toBe(200);
      expect(first.body.accessToken).toBeTruthy();
      expect(first.body.refreshToken).not.toBe(rt);

      // El refresh viejo ya fue rotado: reusarlo debe fallar.
      const reuso = await request(app.getHttpServer())
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: rt });
      expect(reuso.status).toBe(401);
    });
  });

  describe('POST /alertas (publico)', () => {
    it('acepta un SOS sin token y abre una incidencia CRITICA', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/alertas')
        .send({ latitud: -3.4825, longitud: -80.245 });
      expect(res.status).toBe(201);
      expect(res.body.incidenciaId).toBeTruthy();
      createdIncidentIds.push(res.body.incidenciaId);
    });

    it('rechaza sin latitud/longitud (400)', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/alertas')
        .send({});
      expect(res.status).toBe(400);
    });
  });

  describe('GET /unidades/cercanas', () => {
    it('devuelve unidades DISPONIBLES creadas por este test', async () => {
      // Se crea una unidad propia (DISPONIBLE, con ubicacion) en vez de
      // depender de SER-01 sembrada: la BD real puede tenerla OCUPADA.
      const s = Date.now().toString().slice(-6);
      const [unidad] = await ds.query(
        `INSERT INTO unidades_serenazgo (codigo, tipo, placa, estado)
         VALUES ($1, 'PIE', $2, 'DISPONIBLE') RETURNING id`,
        [`test-e2e-$s`, `TST-$s`],
      );
      try {
        await ds.query(
          `INSERT INTO ubicaciones_unidad (unidad_id, ubicacion)
           VALUES ($1, ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography)`,
          [unidad.id, -80.2455, -3.4830],
        );
        const res = await request(app.getHttpServer())
          .get('/api/v1/unidades/cercanas?lat=-3.4830&lon=-80.2455&radio=2000')
          .set('Authorization', `Bearer ${tokenAdmin}`);
        expect(res.status).toBe(200);
        expect(Array.isArray(res.body)).toBe(true);
        expect(res.body.some((u: any) => u.id === unidad.id)).toBe(true);
      } finally {
        await ds.query(`DELETE FROM ubicaciones_unidad WHERE unidad_id = $1`, [unidad.id]);
        await ds.query(`DELETE FROM unidades_serenazgo WHERE id = $1`, [unidad.id]);
      }
    });

    it('exige token (401)', async () => {
      const res = await request(app.getHttpServer())
        .get('/api/v1/unidades/cercanas?lat=-3.4830&lon=-80.2455&radio=2000');
      expect(res.status).toBe(401);
    });
  });

  describe('rutas protegidas por rol (403)', () => {
    it('SERENO no puede crear unidades (solo ADMIN)', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/unidades')
        .set('Authorization', `Bearer ${tokenSereno}`)
        .send({ codigo: 'EGA-403', tipo: 'PATRULLA' });
      expect(res.status).toBe(403);
    });

    it('DIRECTIVO no puede cambiar el estado de una alerta (403)', async () => {
      const res = await request(app.getHttpServer())
        .patch('/api/v1/alertas/00000000-0000-0000-0000-000000000000/estado')
        .set('Authorization', `Bearer ${tokenDirectivo}`)
        .send({ estado: 'ATENDIDA' });
      // DIRECTIVO no esta en @Roles de PATCH /alertas/:id/estado -> 403
      expect(res.status).toBe(403);
    });
  });

  async function tipoIdDe(codigo: string): Promise<number> {
    const rows = await ds.query(`SELECT id FROM tipos_incidencia WHERE codigo = $1`, [codigo]);
    return rows[0].id;
  }
});
