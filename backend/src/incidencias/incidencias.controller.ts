import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IncidenciasService } from './incidencias.service';
import { CreateIncidenciaDto } from './dto/create-incidencia.dto';
import { QueryIncidenciaDto } from './dto/query-incidencia.dto';
import { EstadisticasQueryDto } from './dto/estadisticas-query.dto';
import { ZonasCalorQueryDto } from './dto/zonas-calor-query.dto';
import { CambiarEstadoDto } from './dto/cambiar-estado.dto';
import { AsignarUnidadDto } from './dto/asignar-unidad.dto';
import { Roles } from '../common/decorators/roles.decorator';
import { Public } from '../common/decorators/public.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { UsuarioAutenticado } from '../common/types';
import { RateLimitGuard } from '../common/guards/rate-limit.guard';

@ApiTags('incidencias')
@ApiBearerAuth()
@Controller('incidencias')
export class IncidenciasController {
  constructor(private readonly svc: IncidenciasService) {}

  // Ciudadano sin cuenta puede reportar (u es undefined); con sesion queda registrado.
  @Public()
  @Post() create(@Body() dto: CreateIncidenciaDto, @CurrentUser() u?: UsuarioAutenticado) {
    return this.svc.create(dto, u?.id);
  }

  @Roles('SERENO', 'OPERADOR', 'ADMIN', 'DIRECTIVO')
  @Get() findAll(@Query() q: QueryIncidenciaDto) { return this.svc.findAll(q); }

  @Roles('SERENO', 'OPERADOR', 'ADMIN', 'DIRECTIVO')
  @Get('geojson') geojson() { return this.svc.geojson(); }

  // Datos agregados por celda de ~100 m; nunca incidencias individuales.
  // La ruta va antes de ':id' para que 'zonas-calor' no se enrute por ahi.
  // Publico: permite que ciudadanos consulten zonas de riesgo sin cuenta.
  @Public()
  @UseGuards(RateLimitGuard)
  @Get('zonas-calor') zonasCalor(@Query() q: ZonasCalorQueryDto) { return this.svc.zonasCalor(q); }

  @Roles('ADMIN', 'OPERADOR', 'DIRECTIVO')
  @Get('estadisticas') estadisticas(@Query() q: EstadisticasQueryDto) { return this.svc.estadisticas(q); }

  @Roles('SERENO', 'OPERADOR', 'ADMIN', 'DIRECTIVO')
  @Get(':id') findOne(@Param('id', ParseUUIDPipe) id: string) { return this.svc.findOne(id); }

  @Roles('ADMIN', 'OPERADOR')
  @Patch(':id/estado')
  cambiarEstado(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CambiarEstadoDto, @CurrentUser() u: UsuarioAutenticado) {
    return this.svc.cambiarEstado(id, dto.estado, u.id);
  }

  @Roles('OPERADOR', 'ADMIN')
  @Patch(':id/asignar')
  asignar(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AsignarUnidadDto, @CurrentUser() u: UsuarioAutenticado) {
    return this.svc.asignarUnidad(id, dto.unidadId, u.id);
  }
}