import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsInt, IsOptional, IsString, Min } from 'class-validator';
import { Type } from 'class-transformer';

/**
 * Filtros opcionales del mapa de calor.
 *
 * `tipo` acepta el codigo del catalogo (ROBO, RIA, SOSP, ACC, VIOL, RUIDO,
 * EMER) o el nombre exacto, sin importar mayusculas/minusculas.
 *
 * `minPeso` umbral minimo de peso de la celda (default 3, minimo 1).
 */
export class ZonasCalorQueryDto {
  @ApiPropertyOptional({ description: 'Fecha desde (ISO-8601)' })
  @IsOptional() @IsDateString() desde?: string;

  @ApiPropertyOptional({ description: 'Fecha hasta (ISO-8601)' })
  @IsOptional() @IsDateString() hasta?: string;

  @ApiPropertyOptional({ example: 'ROBO' })
  @IsOptional() @IsString() tipo?: string;

  @ApiPropertyOptional({ description: 'Peso minimo de la celda', default: 3, minimum: 1 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) minPeso?: number;
}
